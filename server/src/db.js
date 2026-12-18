import mongoose from 'mongoose';

mongoose.set('strictQuery', true); // drop filter fields that are not in the schema

export async function connectDB(uri, options = {}) {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000, ...options });
  // Build unique/TTL indexes before serving traffic, so uniqueness is guaranteed from the first request.
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
}

export const disconnectDB = () => mongoose.disconnect();
