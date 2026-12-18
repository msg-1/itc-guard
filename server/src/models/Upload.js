import mongoose from 'mongoose';

const issue = new mongoose.Schema({ row: Number, message: String }, { _id: false });

/** One imported file. A new upload for the same client, period and kind replaces the old one. */
const uploadSchema = new mongoose.Schema(
  {
    ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    clientId: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', required: true },
    kind: { type: String, enum: ['2B', 'BOOKS'], required: true },
    period: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
    filename: { type: String, maxlength: 200 },
    docCount: Number,
    rowErrors: [issue],
    rowWarnings: [issue],
    meta: { type: Object, default: {} },
  },
  { timestamps: true }
);
uploadSchema.index({ clientId: 1, period: 1, kind: 1 }, { unique: true });

uploadSchema.methods.toPublic = function () {
  return {
    id: String(this._id), kind: this.kind, period: this.period, filename: this.filename, docCount: this.docCount,
    errorCount: this.rowErrors.length, warningCount: this.rowWarnings.length,
    errors: this.rowErrors.slice(0, 200), warnings: this.rowWarnings.slice(0, 200), meta: this.meta, createdAt: this.createdAt,
  };
};

export const Upload = mongoose.model('Upload', uploadSchema);
