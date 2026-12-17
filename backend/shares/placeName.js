// What to call a share or server on screen: the last part of the folder chosen
// for it in Setup, so that no server or share name is in the code. null: not set.
const path = require('path');

module.exports = folder => (folder ? path.basename(folder) : null) || null;
