// What a person folder on the file share is called: <user name>_<Human Name>, with
// "_predebian" at the end for a home taken before the move to Debian. A folder
// that does not fit shows its own name and no user name or human name.
const OLD_SUFFIX = '_predebian';

function parsePersonFolder(folder) {
  const bare = folder.endsWith(OLD_SUFFIX) ? folder.slice(0, -OLD_SUFFIX.length) : folder;
  const cut = bare.indexOf('_');
  if (cut < 1 || cut === bare.length - 1) return { userName: null, humanName: null };
  const humanName = bare.slice(cut + 1).split('_').filter(Boolean).join(' ');
  if (!humanName) return { userName: null, humanName: null };
  return { userName: bare.slice(0, cut), humanName };
}

// Names that are the same to a share that ignores upper and lower case.
const sameToShare = (a, b) => a.toLowerCase() === b.toLowerCase();

module.exports = { parsePersonFolder, sameToShare };
