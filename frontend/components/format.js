// Sizes in steps of 1024, with the units that say so.
const UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];

export function formatSize(bytes) {
  if (bytes === null || bytes === undefined) return '';
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(1)} ${UNITS[unit]}`;
}

export const formatCount = count => (count === null || count === undefined ? '' : count.toLocaleString('en-GB'));

// What the server said, or why it could not be asked.
export const serverError = err =>
  (err.response && err.response.data && err.response.data.error) || err.message || 'Something went wrong';
