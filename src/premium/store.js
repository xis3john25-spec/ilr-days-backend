// One document per customer in the `subscribers` collection.
import mongoose from 'mongoose';
import { connectMongo } from '../store.js';
import { statusOf } from './rules.js';

const schema = new mongoose.Schema(
  {
    _id: { type: String }, // Firebase user id, or RevenueCat anonymous id for guests
    premium: { type: Boolean, default: false },
    state: { type: String, default: 'none' }, // trial, active, cancelled, billing_issue, lifetime, expired, refunded
    plan: { type: String, default: null },
    expiresAt: { type: Date, default: null },
    willRenew: { type: Boolean, default: false },
    products: { type: mongoose.Schema.Types.Mixed, default: {} },
    version: { type: Number, required: true },
  },
  { timestamps: true, versionKey: false, minimize: false },
);

const Subscriber = mongoose.model('Subscriber', schema);

export function mongoSubscribers(uri) {
  const connect = () => connectMongo(uri);
  return {
    // How many customers are in each state right now, for the admin dashboard.
    async counts(envs) {
      await connect();
      const wanted = envs.map((e) => (e === 'prod' ? 'PRODUCTION' : 'SANDBOX'));
      const counts = {};
      for await (const doc of Subscriber.find({}, { products: 1 }).lean().cursor()) {
        const products = Object.values(doc.products || {});
        if (!products.some((p) => wanted.includes(p.environment))) continue;
        const { state } = statusOf(doc.products);
        counts[state] = (counts[state] || 0) + 1;
      }
      return counts;
    },
    async find(ids) {
      await connect();
      const docs = await Subscriber.find({ _id: { $in: ids } }).lean();
      return docs.map((d) => ({ id: d._id, products: d.products || {}, version: d.version }));
    },
    // `version` is what the caller read. Returns false if it changed meanwhile.
    async save(id, { products, status }, version) {
      await connect();
      const fields = {
        products,
        premium: status.premium,
        state: status.state,
        plan: status.plan,
        expiresAt: status.expiresAt,
        willRenew: status.willRenew,
        version: version + 1,
      };
      if (version === 0) {
        try {
          await Subscriber.create({ _id: id, ...fields });
          return true;
        } catch (e) {
          if (e.code === 11000) return false;
          throw e;
        }
      }
      const result = await Subscriber.updateOne({ _id: id, version }, { $set: fields });
      return result.matchedCount === 1;
    },
    async remove(ids) {
      await connect();
      await Subscriber.deleteMany({ _id: { $in: ids } });
    },
  };
}
