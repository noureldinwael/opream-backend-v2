'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;

// Normalize to UTC midnight so one report per calendar day is stable
const utcDay = (d) => {
  const x = new Date(d);
  return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()));
};

// Number of Sat-Thu working days in [start, end] inclusive (Egyptian work week)
function workingDaysBetween(start, end) {
  let count = 0;
  for (let t = utcDay(start).getTime(); t <= utcDay(end).getTime(); t += DAY_MS) {
    const dow = new Date(t).getUTCDay(); // 5 = Friday, 6 = Saturday
    if (dow !== 5) count += 1;
  }
  return count;
}

const addDays = (d, n) => new Date(new Date(d).getTime() + n * DAY_MS);
const daysBetween = (a, b) => Math.floor((new Date(b).getTime() - new Date(a).getTime()) / DAY_MS);

module.exports = { DAY_MS, utcDay, workingDaysBetween, addDays, daysBetween };
