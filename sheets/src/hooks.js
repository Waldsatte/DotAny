// Functions the window's modules lend each other. A module that owns a feature puts its entry points here when the
// page starts (e.g. the side panels put `openCF`), and the others call them through this object, so no module has to
// import another's internals and the order the modules load in does not matter. Every entry is optional: callers check
// that it is there (`hooks.openCF?.()`).
export const hooks = {};
