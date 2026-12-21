// Imports
const fetch = require('node-fetch');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');

// Constants
// Toolbox updates itself from this repository (raw files + manifest.json on the branch in config.json)
const AutoUpdateServers = [
    `https://raw.githubusercontent.com/${require('./devbuild').REPOSITORY}/`
];

// Implementation
function forcedirSync(dir) {
    const sep = path.sep;
    const initDir = path.isAbsolute(dir) ? sep : '';
    dir.split(sep).reduce((parentDir, childDir) => {
        const curDir = path.resolve(parentDir, childDir);
        try {
            fs.mkdirSync(curDir);
        } catch (_) {
            // Ignore
        }

        return curDir;
    }, initDir);
}

// A running .exe can't be overwritten on Windows, but it can be renamed.
// Move it aside, write the new file, and delete the old one on a later start.
function writeFileReplacingLocked(filepath, data) {
    try {
        fs.writeFileSync(filepath, data);
    } catch (e) {
        if (!['EBUSY', 'EPERM', 'EACCES'].includes(e.code) || !/\.(exe|dll)$/i.test(filepath) || !fs.existsSync(filepath))
            throw e;
        fs.renameSync(filepath, `${filepath}.old-${Date.now()}`);
        fs.writeFileSync(filepath, data);
    }
}

function removeOldFiles(dir) {
    try {
        for (const name of fs.readdirSync(dir)) {
            if (/\.(exe|dll)\.old-\d+$/i.test(name)) {
                try { fs.unlinkSync(path.join(dir, name)); } catch (_) { /* still in use */ }
            }
        }
    } catch (_) { /* ignore */ }
}

function hash(data) {
    return crypto.createHash('sha256').update(data).digest().toString('hex').toUpperCase();
}

class Updater extends EventEmitter {
    constructor(branch = 'master') {
        super();
        this.setMaxListeners(0);

        this.branch = branch;
    }

    buildPath(relpath) { return path.join(__dirname, '..', relpath); }
    buildURL(serverIndex, relpath) { return new URL(`${AutoUpdateServers[serverIndex]}${this.branch}/${relpath}`); }

    async fetchUrl(serverIndex, relpath) {
        const HTTPAgent = new http.Agent({
            'keepAlive': true
        });
        const HTTPSAgent = new https.Agent({
            'keepAlive': true,
            'rejectUnauthorized': false // temporary fix for Let's Encrypt certificate issues
        });
        const fileUrl = this.buildURL(serverIndex, relpath);
        return await fetch(fileUrl, { 'agent': (fileUrl.protocol === 'https:') ? HTTPSAgent : HTTPAgent });
    }

    async downloadRaw(serverIndex, relpath) {
        return await (await this.fetchUrl(serverIndex, relpath)).buffer();
    }

    async downloadJSON(serverIndex, relpath) {
        return await (await this.fetchUrl(serverIndex, relpath)).json();
    }

    async check(serverIndex = 0) {
        this.emit('check_start', serverIndex);
        if (serverIndex === 0) removeOldFiles(this.buildPath(''));

        try {
            const manifest = await this.downloadJSON(serverIndex, 'manifest.json');

            let operations = [];
            Object.keys(manifest.files).forEach(relpath => {
                const filedata = manifest.files[relpath];
                const filepath = this.buildPath(relpath);

                let expectedHash = null;
                let needsUpdate = false;
                if (typeof filedata === 'object') {
                    expectedHash = filedata.hash.toUpperCase();

                    if (filedata.overwrite === 'only')
                        needsUpdate = fs.existsSync(filepath) && hash(fs.readFileSync(filepath)) !== expectedHash;
                    else
                        needsUpdate = !fs.existsSync(filepath) || (filedata.overwrite && hash(fs.readFileSync(filepath)) !== expectedHash);
                } else {
                    expectedHash = filedata.toUpperCase();
                    needsUpdate = !fs.existsSync(filepath) || hash(fs.readFileSync(filepath)) !== expectedHash;
                }

                if (needsUpdate)
                    operations.push({
                        type: 'update',
                        hash: expectedHash,
                        relpath,
                        abspath: filepath
                    });
            });

            this.emit('check_success', serverIndex, operations);
            return {
                serverIndex,
                operations
            };
        } catch (e) {
            this.emit('check_fail', serverIndex, e);

            if (serverIndex + 1 < AutoUpdateServers.length) {
                return await this.check(serverIndex + 1);
            } else {
                this.emit('check_fail_all');
                return null;
            }
        }
    }

    async run(checkResult = null) {
        this.emit('run_start');
        if (!checkResult)
            checkResult = await this.check();

        let success;
        if (checkResult) {
            success = true;

            if (checkResult.operations.length > 0) {
                this.emit('prepare_start');

                // Prepare and validate operations
                for (let operation of checkResult.operations) {
                    if (operation.type === 'update') {
                        this.emit('download_start', checkResult.serverIndex, operation.relpath);
                        operation.data = await this.downloadRaw(checkResult.serverIndex, operation.relpath);
                        if (operation.hash === hash(operation.data)) {
                            this.emit('download_finish', checkResult.serverIndex, operation.relpath);
                        } else {
                            this.emit('download_error', operation.relpath, operation.hash, hash(operation.data));
                            success = false;
                            break;
                        }
                    }
                }

                this.emit('prepare_finish');

                if (success) {
                    this.emit('execute_start');

                    // All operations have been prepared and validated, so execute them now
                    for (let operation of checkResult.operations) {
                        switch (operation.type) {
                            case 'update': {
                                this.emit('install_start', operation.relpath);
                                try {
                                    forcedirSync(path.dirname(operation.abspath));
                                    writeFileReplacingLocked(operation.abspath, operation.data);
                                    this.emit('install_finish', operation.relpath);
                                } catch (e) {
                                    success = false;
                                    this.emit('install_error', operation.relpath, e);
                                }
                                break;
                            }
                        }
                    }

                    this.emit('execute_finish');
                }
            }
        } else {
            success = false;
        }

        this.emit('run_finish', success);
        return checkResult && checkResult.operations && checkResult.operations.length !== 0;
    }
}

module.exports = Updater;
