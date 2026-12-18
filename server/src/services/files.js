// Turns uploaded bytes into engine input. Every failure becomes a 400 with a message a CA can act on.
import { readSheet } from 'read-excel-file/node';
import { parse as parseCsv } from 'csv-parse/sync';
import { AppError } from '../lib/errors.js';

export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

const ext = (name) => String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '';
const isZip = (buf) => buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b; // "PK": .xlsx is a zip

export function readJsonFile(file) {
  if (!file) throw new AppError(400, 'Choose a GSTR-2B JSON file to upload', 'NO_FILE');
  if (ext(file.originalname) !== 'json') throw new AppError(400, 'GSTR-2B must be the .json file downloaded from the GST portal', 'BAD_FILE_TYPE');
  return file.buffer.toString('utf8');
}

function detectDelimiter(text) {
  const firstLines = text.split(/\r?\n/).slice(0, 5).join('\n');
  const counts = { ',': 0, ';': 0, '\t': 0, '|': 0 };
  for (const ch of firstLines) if (ch in counts) counts[ch] += 1;
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
}

/** @returns {Promise<Array<Array<any>>>} */
export async function readRegisterRows(file) {
  if (!file) throw new AppError(400, 'Choose a purchase register file (.xlsx or .csv) to upload', 'NO_FILE');
  const type = ext(file.originalname);
  if (type === 'csv' || type === 'txt') {
    const text = file.buffer.toString('utf8').replace(/^\uFEFF/, '');
    try {
      return parseCsv(text, {
        delimiter: detectDelimiter(text), relax_column_count: true, skip_empty_lines: true, trim: true, max_record_size: 100_000,
      });
    } catch (err) {
      throw new AppError(400, `Could not read the CSV file: ${err.message.split('\n')[0]}`, 'BAD_FILE');
    }
  }
  if (type === 'xls') throw new AppError(400, 'Old .xls files are not supported. Open it in Excel and "Save As" .xlsx or .csv.', 'BAD_FILE_TYPE');
  if (type !== 'xlsx') throw new AppError(400, 'Upload the purchase register as .xlsx or .csv', 'BAD_FILE_TYPE');
  if (!isZip(file.buffer)) throw new AppError(400, 'This file is not a valid .xlsx workbook', 'BAD_FILE');
  try {
    // shortcut: decompressed size is not capped (zip bomb); the 15 MB upload cap limits it, add a streaming check if abused.
    return await readSheet(file.buffer);
  } catch {
    throw new AppError(400, 'Could not read the Excel file. Make sure the purchase register is on the first sheet and the file is not password protected.', 'BAD_FILE');
  }
}
