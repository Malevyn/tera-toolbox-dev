<img src="bin/gui/assets/logo-256.png" width="96" alt="">

# TERA Toolbox (Malevyn's build)

A faster, redesigned TERA Toolbox for private servers on patches 92.04 and 100.02 (x64).
Works with existing Toolbox mods.

## Download

**[Download TeraToolboxSetup.exe](https://github.com/Malevyn/tera-toolbox-dev/releases/latest/download/TeraToolboxSetup.exe)**

1. Run the installer. If Windows shows *"Windows protected your PC"*, click **More info**, then **Run anyway**.
   (The installer isn't code-signed, so Windows doesn't recognise it yet.)
2. Start **TERA Toolbox** from the Start menu or desktop. It asks for admin rights, like the original.
3. Press **Start**, then launch the game as usual.

Toolbox updates itself from this repository, and your mods keep updating as before.

## What's different from the original

- **New interface**: dark or light, with the same window size as the original. Drag to resize or maximize.
- **Clearer log**: every line shows which mod wrote it; you can filter to warnings or errors.
- **Mods tab**: shows which mods had warnings this session, and the readme, support link and uninstall option for each mod.
- **About 2× faster packet handling** with a typical set of mods. Mods see exactly the same data as before.
- **Crash protection**: a mod that keeps crashing is turned off for that connection instead of flooding the log or lagging the game.
- **Developer tools**: a packet inspector and per-mod timing.

## For developers

- `bin/devbuild.js`: build flags (`DEV_BUILD` shows the developer tabs).
- `build_manifest.py`: regenerates `manifest.json`, which installed copies use to update.
  GitHub Actions runs it automatically on every push to `master`.
- **New installer release**: change `VERSION` in `bin/devbuild.js` and push to `master` (or run *Actions → Build installer* on GitHub).
- See [README-DEV.md](README-DEV.md) for the full list of changes, and [doc/main.md](doc/main.md) for mod development.

## Credits

Based on [TERA Toolbox](https://github.com/tera-toolbox/tera-toolbox) by Caali, Pinkie Pie and contributors,
and the private-server fork [tera-private-toolbox](https://github.com/tera-private-toolbox/tera-toolbox) by HSDN.
All mods belong to their authors.
