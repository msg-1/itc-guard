import mongoose from 'mongoose';

const reconRunSchema = new mongoose.Schema(
  {
    ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    clientId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    period: { type: String, required: true },
    asOf: String,
    options: { type: Object, default: {} },
    summary: { type: Object, required: true },
    vendors: { type: Array, default: [] },
    uploads: { type: Object, default: {} }, // which upload ids were used
  },
  { timestamps: true }
);
reconRunSchema.index({ clientId: 1, period: 1, createdAt: -1 });

reconRunSchema.methods.toPublic = function () {
  return {
    id: String(this._id), clientId: String(this.clientId), period: this.period, asOf: this.asOf, options: this.options,
    summary: this.summary, vendors: this.vendors, createdAt: this.createdAt,
  };
};

const reconItemSchema = new mongoose.Schema(
  {
    runId: { type: mongoose.Schema.Types.ObjectId, required: true },
    clientId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    key: { type: String, required: true }, // stable across re-runs, used to carry review decisions forward
    status: { type: String, required: true },
    supplierGstin: String,
    itcAtRisk: Number,
    flagCodes: [String],
    item: { type: Object, required: true },
    review: {
      state: { type: String, enum: ['OPEN', 'RESOLVED', 'IGNORED'], default: 'OPEN' },
      note: { type: String, maxlength: 1000, default: '' },
      by: String,
      at: Date,
    },
  },
  { versionKey: false }
);
reconItemSchema.index({ runId: 1, status: 1 });
reconItemSchema.index({ runId: 1, itcAtRisk: -1 });

reconItemSchema.methods.toPublic = function () {
  return { ...this.item, id: String(this._id), review: this.review };
};

const followupSchema = new mongoose.Schema(
  {
    clientId: { type: mongoose.Schema.Types.ObjectId, required: true },
    gstin: { type: String, required: true },
    state: { type: String, enum: ['TO_CONTACT', 'CONTACTED', 'RESOLVED'], default: 'TO_CONTACT' },
    note: { type: String, maxlength: 2000, default: '' },
    contactedAt: Date,
  },
  { timestamps: true }
);
followupSchema.index({ clientId: 1, gstin: 1 }, { unique: true });

export const ReconRun = mongoose.model('ReconRun', reconRunSchema);
export const ReconItem = mongoose.model('ReconItem', reconItemSchema);
export const VendorFollowup = mongoose.model('VendorFollowup', followupSchema);
