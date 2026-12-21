const mui = require('tera-toolbox-mui').DefaultInstance;
const { Connection, RealClient } = require('tera-network-proxy');

function onConnectionError(err) {
    switch (err.code) {
        case 'ECONNREFUSED':
        case 'ETIMEDOUT':
            console.error(mui.get('connection-manager/error-ECONNREFUSED-ETIMEDOUT-1', { address: err.address, port: err.port, code: err.code }));
            console.error(mui.get('connection-manager/error-ECONNREFUSED-ETIMEDOUT-2'));
            console.error(mui.get('connection-manager/error-ECONNREFUSED-ETIMEDOUT-3'));
            break;
        case 'ECONNABORTED':
        case 'ECONNRESET':
        case 'EPIPE':
            console.error(mui.get('connection-manager/error-ECONNABORTED-ECONNRESET-EPIPE-1', { code: err.code }));
            console.error(mui.get('connection-manager/error-ECONNABORTED-ECONNRESET-EPIPE-2'));
            console.error(mui.get('connection-manager/error-ECONNABORTED-ECONNRESET-EPIPE-3'));
            break;
        default:
            console.error(err);
            break;
    }
}

class ConnectionManager {
    constructor(modManager) {
        this.modManager = modManager;
        this.activeConnections = new Set;
        // Optional listeners (used by the packet inspector)
        this.onConnectionAdded = null;
        this.onConnectionRemoved = null;
        this.onModuleFault = null;     // (moduleName, turnedOff) => void, used by the GUI
    }

    // A mod threw too many errors in a short time on this connection.
    // Turn it off for this connection only; it loads again on the next connection.
    _handleModuleFault(dispatch, name, errorCount) {
        if (this.modManager.isCoreMod(name)) {
            console.warn(`warn:[toolbox] WARNING: Core mod ${name} had ${errorCount} errors in 10 seconds. It was left on because other mods need it.`);
            this._notifyFault(name, false);
            return false;
        }

        const mod = this.modManager.get(name);
        try {
            if (mod) this.modManager.unloadNetwork(mod, dispatch, false);
        } finally {
            dispatch.unhookModule(name);
        }
        console.error(`[toolbox] ERROR: ${name} was turned off because it kept crashing (${errorCount} errors in 10 seconds). It will load again the next time you connect.`);
        this._notifyFault(name, true);
        return true;
    }

    _notifyFault(name, turnedOff) {
        if (!this.onModuleFault) return;
        try { this.onModuleFault(name, turnedOff); } catch (e) { console.error(e); }
    }

    _notify(listener, connection) {
        if (!listener) return;
        try { listener(connection); } catch (e) { console.error(e); }
    }

    destructor() {
        this.activeConnections.forEach(connection => connection.close());
        this.activeConnections.clear();
    }

    start(target, socket, metadata, clientInterfaceConnection) {
        socket.setNoDelay(true);

        const connection = new Connection(metadata, clientInterfaceConnection);
        const dispatch = connection.dispatch;

        const client = new RealClient(connection, socket);
        const srvConn = connection.connect(client, {
            host: target.ip,
            port: target.port
        });

        // Initialize server connection
        let remote = '???';

        socket.on('error', onConnectionError);

        srvConn.on('connect', () => {
            if (!connection.dispatch) {
                connection.close();
            } else {
                remote = `${socket.remoteAddress}:${socket.remotePort}`;
                console.log(mui.get('connection-manager/connected', { remote, remoteAddress: srvConn.remoteAddress, remotePort: srvConn.remotePort }));

                const dispatch = connection.dispatch;
                dispatch.onModuleFault = (name, errorCount) => this._handleModuleFault(dispatch, name, errorCount);
                this.modManager.loadAllNetwork(dispatch);
                this.activeConnections.add(connection);
                this._notify(this.onConnectionAdded, connection);
            }
        });

        srvConn.on('error', (err) => {
            this.modManager.unloadAllNetwork(dispatch);

            onConnectionError(err);
            if (this.activeConnections.delete(connection))
                this._notify(this.onConnectionRemoved, connection);
        });

        srvConn.on('close', () => {
            this.modManager.unloadAllNetwork(dispatch);

            console.log(mui.get('connection-manager/disconnected', { remote }));
            if (this.activeConnections.delete(connection))
                this._notify(this.onConnectionRemoved, connection);
        });
    }
}

module.exports = ConnectionManager;
