"""Builds manifest.json: every Toolbox file and its SHA-256 hash.

Installed copies download manifest.json from the repository and fetch any file
whose hash differs, so run this after every change (GitHub Actions does it for
you on each push to master, see .github/workflows/manifest.yml).
"""
import hashlib
import json
import os

SKIP_DIRS = ('.git', '.github', 'installer', 'mods', 'node_modules/electron')
SKIP_FILES = {
    '.gitignore',
    '.gitattributes',
    'build_manifest.bat',
    'build_manifest.py',
    'manifest.json',
    'config.json',
}


def is_skipped(path):
    # The .exe launchers stay running while Toolbox is open, so Windows locks them.
    # They are delivered by the installer instead of by self-update.
    if path.endswith('.exe') and '/' not in path:
        return True
    return path in SKIP_FILES or any(path == d or path.startswith(d + '/') for d in SKIP_DIRS)


def list_files(root):
    files = []
    for folder, dirs, names in os.walk(root):
        dirs.sort()
        for name in sorted(names):
            path = os.path.relpath(os.path.join(folder, name), root).replace(os.sep, '/')
            if not is_skipped(path):
                files.append(path)
    return files


def sha256(path):
    with open(path, 'rb') as fh:
        return hashlib.sha256(fh.read()).hexdigest()


if __name__ == '__main__':
    root = os.path.dirname(os.path.abspath(__file__))
    manifest = {'files': {path: sha256(os.path.join(root, path)) for path in list_files(root)}}
    with open(os.path.join(root, 'manifest.json'), 'w', newline='\n') as fh:
        fh.write(json.dumps(manifest, indent=2))  # indented for readable diffs
    print(f"manifest.json: {len(manifest['files'])} files")
