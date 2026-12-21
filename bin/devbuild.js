// Build flags.
//
// DEV_BUILD: shows the developer tabs (Packets, Timing) and the DEV badge.
//            Set to false for a build for friends.
//
// LOCK_SELF_UPDATE: when true, Toolbox never updates itself. Only needed if the
//            updater points at a repository you don't control. This build updates
//            from your own repository (see AutoUpdateServers in update-self.js),
//            so it is off.
module.exports = {
    DEV_BUILD: true,
    LOCK_SELF_UPDATE: false,
    VERSION: '1.0.0-dev',
    REPOSITORY: 'Malevyn/tera-toolbox-dev'
};
