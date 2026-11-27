// One backup document per user. `revision` goes up on every save, so a phone
// with old data cannot silently overwrite newer data.
import mongoose from 'mongoose';

const schema = new mongoose.Schema(
  {
    _id: { type: String }, // Firebase user id
    revision: { type: Number, required: true },
    data: { type: mongoose.Schema.Types.Mixed, required: true },
  },
  { timestamps: true, versionKey: false, minimize: false },
);

const Backup = mongoose.model('Backup', schema);

// Vercel starts the code on demand, so connect when first needed and reuse it.
let connecting;
export function connectMongo(uri) {
  if (!uri) return Promise.reject(new Error('MONGODB_URI is not set'));
  if (!connecting) {
    connecting = mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 }).catch((e) => {
      connecting = undefined; // try again on the next request
      throw e;
    });
  }
  return connecting;
}

export function mongoStore(uri) {
  const connect = () => connectMongo(uri);
  return {
    async get(uid) {
      await connect();
      const doc = await Backup.findById(uid).lean();
      return doc ? { revision: doc.revision, data: doc.data } : { revision: 0, data: null };
    },
    // Returns the new revision, or null if `baseRevision` is out of date.
    async save(uid, data, baseRevision) {
      await connect();
      if (baseRevision === 0) {
        try {
          await Backup.create({ _id: uid, revision: 1, data });
          return 1;
        } catch (e) {
          if (e.code === 11000) return null; // already exists
          throw e;
        }
      }
      const doc = await Backup.findOneAndUpdate(
        { _id: uid, revision: baseRevision },
        { $set: { data }, $inc: { revision: 1 } },
        { returnDocument: 'after' },
      ).lean();
      return doc ? doc.revision : null;
    },
    async remove(uid) {
      await connect();
      await Backup.deleteOne({ _id: uid });
    },
  };
}
