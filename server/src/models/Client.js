import mongoose from 'mongoose';

/** A GSTIN the firm reconciles. Every query is scoped by ownerId. */
const clientSchema = new mongoose.Schema(
  {
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    gstin: { type: String, required: true, uppercase: true, trim: true },
    tolerance: { type: Number, default: 10, min: 0, max: 1000 }, // rupees per tax head
    isSample: { type: Boolean, default: false },
  },
  { timestamps: true }
);
clientSchema.index({ ownerId: 1, gstin: 1 }, { unique: true });

clientSchema.methods.toPublic = function () {
  return {
    id: String(this._id), name: this.name, gstin: this.gstin, tolerance: this.tolerance, isSample: this.isSample, createdAt: this.createdAt,
  };
};

export const Client = mongoose.model('Client', clientSchema);
