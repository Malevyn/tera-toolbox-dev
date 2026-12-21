// Packet inspector (dev build)
//
// Records every packet that passes through the proxy, *only while recording is on*.
// When it is off, no hook is installed, so the proxy runs exactly as before.
//
// It uses one raw '*' hook per connection with a very late order, so it sees each
// packet after all mods have run (what the game/server actually receives), plus
// packets that mods created (fake) or blocked (silenced).

const HOOK_NAME = 'toolbox-packet-inspector';
const HOOK_ORDER = 1e9;
const MAX_STORED = 5000;      // packets kept in memory for the detail view
const MAX_PER_FLUSH = 1000;   // packets sent to the window per flush
const FLUSH_MS = 100;
const MAX_HEX_BYTES = 4096;

function jsonReplacer(_key, value) {
    if (typeof value === 'bigint') return `${value.toString()}n`;
    if (value && value.type === 'Buffer' && Array.isArray(value.data)) return `<${value.data.length} bytes>`;
    return value;
}

class PacketInspector {
    constructor(send) {
        this.send = send;                 // (channel, ...args) => void
        this.connectionManager = null;
        this.connections = new Map();     // connection -> { id, label, hook }
        this.nextConnectionId = 1;
        this.recording = false;
        this.stored = [];                 // ring of full entries (with data)
        this.byId = new Map();
        this.nextPacketId = 1;
        this.pending = [];                // summaries not yet sent to the window
        this.dropped = 0;
        this.flushTimer = null;
    }

    // ---- proxy lifecycle -------------------------------------------------
    attach(connectionManager) {
        this.detach();
        this.connectionManager = connectionManager;
        connectionManager.onConnectionAdded = connection => this._addConnection(connection);
        connectionManager.onConnectionRemoved = connection => this._removeConnection(connection);
        connectionManager.activeConnections.forEach(connection => this._addConnection(connection));
    }

    detach() {
        if (this.connectionManager) {
            this.connectionManager.onConnectionAdded = null;
            this.connectionManager.onConnectionRemoved = null;
        }
        for (const connection of [...this.connections.keys()])
            this._removeConnection(connection);
        this.connectionManager = null;
    }

    _addConnection(connection) {
        if (this.connections.has(connection)) return;
        const id = this.nextConnectionId++;
        const serverId = connection.metadata && connection.metadata.serverId;
        const info = { id, label: serverId !== undefined ? `#${id} · server ${serverId}` : `#${id}`, hook: null };
        this.connections.set(connection, info);
        if (this.recording) this._hook(connection, info);
        this._sendStatus();
    }

    _removeConnection(connection) {
        const info = this.connections.get(connection);
        if (!info) return;
        this._unhook(connection, info);
        this.connections.delete(connection);
        this._sendStatus();
    }

    // ---- hooks -----------------------------------------------------------
    _hook(connection, info) {
        const dispatch = connection.dispatch;
        if (!dispatch || info.hook) return;

        info.hook = dispatch.hook(HOOK_NAME, '*', 'raw', {
            order: HOOK_ORDER,
            filter: { fake: null, incoming: null, modified: null, silenced: null }
        }, (code, data, incoming, fake) => {
            this._capture(info, dispatch, code, data, incoming, fake);
            // returning nothing = never changes or blocks the packet
        });
    }

    _unhook(connection, info) {
        if (!info.hook) return;
        try {
            if (connection.dispatch) connection.dispatch.unhook(info.hook);
        } catch (_) { /* connection already gone */ }
        info.hook = null;
    }

    _capture(info, dispatch, code, data, incoming, fake) {
        const entry = {
            id: this.nextPacketId++,
            t: Date.now(),
            conn: info.id,
            dir: incoming ? 'in' : 'out',
            code,
            name: dispatch.protocolMap.code.get(code) || null,
            len: data.length,
            fake: !!fake,
            modified: !!data.$modified,
            silenced: !!data.$silenced,
            data,        // already a private copy made by dispatch for raw hooks
            dispatch
        };

        this.stored.push(entry);
        this.byId.set(entry.id, entry);
        if (this.stored.length > MAX_STORED) {
            const old = this.stored.shift();
            this.byId.delete(old.id);
        }

        this.pending.push(entry);
        if (!this.flushTimer)
            this.flushTimer = setTimeout(() => this._flush(), FLUSH_MS);
    }

    _summary(entry) {
        const { id, t, conn, dir, code, name, len, fake, modified, silenced } = entry;
        return { id, t, conn, dir, code, name, len, fake, modified, silenced };
    }

    _flush() {
        this.flushTimer = null;
        if (this.pending.length === 0) return;

        let batch = this.pending;
        this.pending = [];
        if (batch.length > MAX_PER_FLUSH) {
            this.dropped += batch.length - MAX_PER_FLUSH;
            batch = batch.slice(-MAX_PER_FLUSH);
        }
        this.send('packets batch', batch.map(e => this._summary(e)), this.dropped);
    }

    // ---- controls from the window ---------------------------------------
    setRecording(on) {
        on = !!on;
        if (on === this.recording) return this._sendStatus();
        this.recording = on;
        for (const [connection, info] of this.connections) {
            if (on) this._hook(connection, info);
            else this._unhook(connection, info);
        }
        if (!on) this._flush();
        this._sendStatus();
    }

    clear() {
        this.stored = [];
        this.byId.clear();
        this.pending = [];
        this.dropped = 0;
        this._sendStatus();
    }

    detail(id) {
        const entry = this.byId.get(id);
        if (!entry)
            return { id, error: 'This packet is no longer in memory (only the newest 5000 are kept).' };

        const result = {
            ...this._summary(entry),
            hex: entry.data.slice(0, MAX_HEX_BYTES).toString('hex'),
            hexTruncated: entry.data.length > MAX_HEX_BYTES,
            parsed: null,
            version: null,
            parseError: null
        };

        if (!entry.name) {
            result.parseError = `Opcode ${entry.code} is not mapped for this patch.`;
            return result;
        }

        try {
            const version = entry.dispatch.latestDefVersion.get(entry.name);
            if (version === undefined) {
                result.parseError = `No definition found for ${entry.name}.`;
                return result;
            }
            result.version = version;
            const parsed = entry.dispatch.fromRaw(entry.name, version, entry.data);
            result.parsed = JSON.stringify(parsed, jsonReplacer, 2);
        } catch (e) {
            result.parseError = `Could not parse: ${e.message}`;
        }
        return result;
    }

    status() {
        return {
            recording: this.recording,
            connections: [...this.connections.values()].map(c => ({ id: c.id, label: c.label })),
            stored: this.stored.length,
            dropped: this.dropped
        };
    }

    _sendStatus() {
        this.send('packets status', this.status());
    }

    destructor() {
        this.setRecording(false);
        this.detach();
        if (this.flushTimer) clearTimeout(this.flushTimer);
        this.flushTimer = null;
    }
}

module.exports = PacketInspector;
