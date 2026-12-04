// ---------------------------------------------------------------------------
// Fast start when the MHT folder is on a network share (e.g. an SMB volume under /Volumes).
// Loading node_modules file by file over SMB takes about a minute. The first start
// loads them from the share and then copies them to a local cache in the background;
// later starts load them from the cache (a second or two). The cache is used only
// while it matches this folder's package-lock.json, so an `npm install` refreshes it.
//
//   const modcache = require('./mht_modcache')(module);   // before require('express') etc.
//   ... after the server is listening:  modcache.refresh();
// ---------------------------------------------------------------------------
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

module.exports = function useLocalModules(callerModule) {
    const dir = __dirname;
    const share = path.join(dir, 'node_modules');
    const cache = process.env.MHT_MODULE_CACHE || path.join(os.homedir(), 'Library', 'Application Support', 'MHT', 'node_modules');
    const stamp = path.join(cache, '.mht-package-lock.json');
    const onShare = /^\/Volumes\//.test(dir) || !!process.env.MHT_MODULE_CACHE;
    const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (_) { return null; } };
    const lock = onShare ? read(path.join(dir, 'package-lock.json')) : null;
    const fresh = !!lock && read(stamp) === lock && fs.existsSync(path.join(cache, 'express'));
    if (fresh) callerModule.paths.unshift(cache);

    let started = false;
    return {
        fresh,
        cache,
        // Copy node_modules to the local cache in the background (only when it is missing or old)
        refresh() {
            if (!onShare || !lock || fresh || started) return;
            started = true;
            try {
                // rsync (retried: SMB can drop), then check every dependency loads from the copy,
                // and only then mark the cache as valid for this package-lock.json
                const check = `const p=require('path');for(const d of Object.keys(require(process.env.D+'/package.json').dependencies||{}))require(p.join(process.env.C,d));`;
                const p = spawn('/bin/sh', ['-c',
                    'mkdir -p "$C"; rm -f "$C/.mht-package-lock.json"; r=1; for i in 1 2 3; do rsync -a --delete --exclude .DS_Store "$S/" "$C/"; r=$?; ' +
                    '[ $r -eq 0 ] || [ $r -eq 24 ] && break; sleep 5; done; ' +
                    '{ [ $r -eq 0 ] || [ $r -eq 24 ]; } && "$NODE" -e "$CHECK" && cp "$L" "$C/.mht-package-lock.json"'], {
                    env: { ...process.env, C: cache, S: share, D: dir, L: path.join(dir, 'package-lock.json'), NODE: process.execPath, CHECK: check },
                    detached: true, stdio: 'ignore'
                });
                p.unref();
            } catch (_) {}
        }
    };
};
