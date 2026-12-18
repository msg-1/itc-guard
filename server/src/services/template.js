import writeExcelFile from 'write-excel-file/node';
import { TEMPLATE_HEADERS } from '../engine/books.js';

let cached = null;

/** Purchase register template with two example rows. Built once. */
export async function templateWorkbook() {
  cached ??= await writeExcelFile([{
    sheet: 'Purchase register',
    data: [
      TEMPLATE_HEADERS.map((value) => ({ value, fontWeight: 'bold', backgroundColor: '#E8EDF7' })),
      ['27AAPFU0939F1ZV', 'Example Supplier', 'Invoice', 'INV/26-27/001', '05-10-2026', '27', 10000, 1800, 0, 0, 0, 11800, 'N', '20-10-2026'],
      ['27AAPFU0939F1ZV', 'Example Supplier', 'Credit Note', 'CN-001', '12-10-2026', '27', 1000, 180, 0, 0, 0, 1180, 'N', ''],
    ],
    columns: TEMPLATE_HEADERS.map(() => ({ width: 16 })),
    stickyRowsCount: 1,
  }]).toBuffer();
  return cached;
}
