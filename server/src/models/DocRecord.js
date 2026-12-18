import mongoose from 'mongoose';

/** A parsed document (invoice / note) from a 2B or books upload. Stored as the engine's plain object. */
const docRecordSchema = new mongoose.Schema(
  {
    uploadId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    clientId: { type: mongoose.Schema.Types.ObjectId, required: true },
    kind: { type: String, enum: ['2B', 'BOOKS'], required: true },
    period: { type: String, required: true },
    doc: { type: Object, required: true },
  },
  { versionKey: false }
);
docRecordSchema.index({ clientId: 1, kind: 1, period: 1 });

export const DocRecord = mongoose.model('DocRecord', docRecordSchema);
