// Analytics data in MongoDB. Everything is anonymous: an install is a random id
// made by the app, never linked to a name, email or account.
import mongoose from 'mongoose';
import { connectMongo } from '../store.js';

const { Schema } = mongoose;
const KEEP_RAW_DAYS = 180;
const options = { versionKey: false, minimize: false };

const eventSchema = new Schema({
  installId: String, name: String, ts: Number, day: String, env: String, props: Schema.Types.Mixed,
  createdAt: { type: Date, default: Date.now, expires: KEEP_RAW_DAYS * 24 * 3600 },
}, options);
eventSchema.index({ installId: 1, ts: -1 });
eventSchema.index({ day: 1, env: 1, name: 1 });

const installSchema = new Schema({
  _id: String,
  firstSeen: Number, firstDay: { type: String, index: true },
  lastSeen: { type: Number, index: true }, lastDay: String,
  env: String, platform: String, osVersion: String, appVersion: String, locale: String,
  country: String, city: String, traits: Schema.Types.Mixed,
}, options);

const activeSchema = new Schema({ day: String, installId: String, env: String }, options);
activeSchema.index({ day: 1, installId: 1 }, { unique: true });

const statSchema = new Schema({ scope: String, day: String, env: String, counts: Schema.Types.Mixed, dims: Schema.Types.Mixed }, options);
statSchema.index({ scope: 1, day: 1, env: 1 }, { unique: true });

const visitorSchema = new Schema({
  day: String, env: String, visitorId: String, action: String,
  createdAt: { type: Date, default: Date.now, expires: KEEP_RAW_DAYS * 24 * 3600 },
}, options);
visitorSchema.index({ day: 1, env: 1, visitorId: 1, action: 1 }, { unique: true });

const surveySchema = new Schema({
  installId: String, attemptId: String, reason: String, need: String, comment: String, plan: String, price: String,
  source: String, trialOffered: Boolean, env: String, platform: String, osVersion: String, appVersion: String,
  locale: String, country: String, day: { type: String, index: true }, at: Number,
}, options);
surveySchema.index({ installId: 1, attemptId: 1 }, { unique: true });

const paymentSchema = new Schema({
  _id: String, type: String, env: String, productId: String, periodType: String, priceUsd: Number, price: Number,
  currency: String, country: String, cancelReason: String, trialConversion: Boolean,
  day: { type: String, index: true }, at: Number,
}, options);

const model = (name, schema) => mongoose.models[name] || mongoose.model(name, schema);
const Event = model('AnalyticsEvent', eventSchema);
const Install = model('Install', installSchema);
const Active = model('DailyActive', activeSchema);
const Stat = model('DailyStat', statSchema);
const Visitor = model('WebVisitor', visitorSchema);
const Survey = model('PurchaseSurvey', surveySchema);
const Payment = model('PaymentEvent', paymentSchema);

const duplicate = (e) => e?.code === 11000;
// Insert once; false means it was already there.
async function once(Model, doc) {
  try {
    await Model.create(doc);
    return true;
  } catch (e) {
    if (duplicate(e)) return false;
    throw e;
  }
}

export function mongoAnalytics(uri) {
  const connect = () => connectMongo(uri);
  const run = (fn) => async (...args) => {
    await connect();
    return fn(...args);
  };

  return {
    upsertInstall: run(async (id, { onCreate, always }) => {
      const update = () => Install.updateOne({ _id: id }, { $setOnInsert: onCreate, $set: always }, { upsert: true });
      try {
        return (await update()).upsertedCount > 0;
      } catch (e) {
        if (!duplicate(e)) throw e;
        await update(); // two requests created it at the same moment
        return false;
      }
    }),
    addEvents: run((events) => Event.insertMany(events, { ordered: false })),
    addActive: run((day, installId, env) => once(Active, { day, installId, env })),
    increment: run(async (scope, day, env, inc) => {
      const update = () => Stat.updateOne({ scope, day, env }, { $inc: inc }, { upsert: true });
      try {
        await update();
      } catch (e) {
        if (!duplicate(e)) throw e;
        await update();
      }
    }),
    addVisitor: run((v) => once(Visitor, v)),
    addSurvey: run((s) => once(Survey, s)),
    addPayment: run(({ eventId, ...p }) => once(Payment, { _id: eventId, ...p })),

    stats: run((scope, from, envs) => Stat.find({ scope, day: { $gte: from }, env: { $in: envs } }).lean()),
    actives: run((from, envs) => Active.find({ day: { $gte: from }, env: { $in: envs } }, { _id: 0, day: 1, installId: 1 }).lean()),
    countInstalls: run((envs) => Install.countDocuments({ env: { $in: envs } })),
    // Installs seen since `since` (a time in milliseconds), newest first.
    installs: run(async (since, envs, limit = 20000) => (await Install.find({ lastSeen: { $gte: since }, env: { $in: envs } })
      .sort({ lastSeen: -1 }).limit(limit).lean()).map(({ _id, ...i }) => ({ id: _id, ...i }))),
    // How many different people did each thing.
    uniqueUsers: run(async (from, envs) => {
      const rows = await Event.aggregate([
        { $match: { day: { $gte: from }, env: { $in: envs } } },
        { $group: { _id: { name: '$name', installId: '$installId' } } },
        { $group: { _id: '$_id.name', users: { $sum: 1 } } },
      ]).allowDiskUse(true);
      return Object.fromEntries(rows.map((r) => [r._id, r.users]));
    }),
    installEvents: run((installId, limit = 300) => Event.find({ installId }, { _id: 0, name: 1, ts: 1, props: 1 })
      .sort({ ts: -1 }).limit(limit).lean()),
    surveys: run((from, envs) => Survey.find({ day: { $gte: from }, env: { $in: envs } }, { _id: 0 }).sort({ at: -1 }).limit(1000).lean()),
    payments: run((from, envs) => Payment.find({ day: { $gte: from }, env: { $in: envs } }).sort({ at: -1 }).limit(5000).lean()),
  };
}
