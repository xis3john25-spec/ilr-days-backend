// Small per-account settings, kept apart from the trip backup so changing them
// never causes a backup conflict.
import mongoose from 'mongoose';
import { connectMongo } from './store.js';

const schema = new mongoose.Schema(
  {
    _id: { type: String }, // Firebase user id
    language: { type: String },
  },
  { timestamps: true, versionKey: false },
);

const Preference = mongoose.models.UserPreference || mongoose.model('UserPreference', schema);

export function mongoPreferences(uri) {
  const connect = () => connectMongo(uri);
  return {
    async setLanguage(uid, language) {
      await connect();
      await Preference.updateOne({ _id: uid }, { $set: { language } }, { upsert: true });
    },
    async remove(uid) {
      await connect();
      await Preference.deleteOne({ _id: uid });
    },
  };
}
