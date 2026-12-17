'use strict';

// Escapes a cell and neutralises spreadsheet formula injection (cells starting with = + - @ or tab/CR)
function cell(value) {
  if (value === null || value === undefined) return '';
  let s = value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

function toCsv(columns, rows) {
  const header = columns.map((c) => cell(c.header)).join(',');
  const body = rows.map((row) => columns.map((c) => cell(c.get(row))).join(','));
  return [header, ...body].join('\n');
}

module.exports = { toCsv };
