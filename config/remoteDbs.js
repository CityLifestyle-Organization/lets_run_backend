// config/remoteDbs.js
//
// City Lifestyle (cl), Let's Run (lr) and Cafe Launching (cafe) each have their
// OWN database. Every app opens a second, third connection to the OTHER two so
// that the Contact Book of each app shows the data of all three:
//
//   City Lifestyle contact book = City Lifestyle + Let's Run + Cafe Launching
//   Let's Run contact book      = Let's Run + City Lifestyle + Cafe Launching
//   Cafe Launching contact book = Cafe Launching + City Lifestyle + Let's Run
//
// .env (add the addresses of the OTHER two apps, e.g. in Cafe Launching):
//   CITY_LIFESTYLE_MONGO_URI=mongodb+srv://user:pass@cluster/<city-lifestyle-db>
//   LETS_RUN_MONGO_URI=mongodb+srv://user:pass@cluster/<lets-run-db>
//   CAFE_LAUNCHING_MONGO_URI=mongodb+srv://user:pass@cluster/<cafe-launching-db>
//
// An address that is not set -> that app is simply not shown (everything else works).
// A connection is opened on first use (not at start-up): a wrong address never stops the server.
const mongoose = require("mongoose");

// Tags: cl = Parv, creator = City Lifestyle, lr = Let's Run, cafe = Achieve, sparkle = Sparkle.
const ENV_KEY = {
  cl: "PARV_MONGO_URI",
  creator: "CITY_LIFESTYLE_MONGO_URI",
  lr: "LETS_RUN_MONGO_URI",
  cafe: "CAFE_LAUNCHING_MONGO_URI",
  sparkle: "SPARKLE_MONGO_URI",
};

const LABEL = { cl: "Parv", creator: "City Lifestyle", lr: "Let's Run", cafe: "Achieve", sparkle: "Sparkle" };

const promises = {};

const isConfigured = (key) => Boolean(String(process.env[ENV_KEY[key]] || "").trim());

const getConnection = (key) => {
  if (!ENV_KEY[key] || !isConfigured(key)) return null;

  if (!promises[key]) {
    const connection = mongoose.createConnection(process.env[ENV_KEY[key]], {
      serverSelectionTimeoutMS: 8000,
    });
    promises[key] = connection
      .asPromise()
      .then(() => {
        console.log(`[${key}] connected: ${connection.host}/${connection.name}`);
        return connection;
      })
      .catch((error) => {
        promises[key] = null; // try again next time
        throw error;
      });
  }
  return promises[key];
};

module.exports = { getConnection, isConfigured, ENV_KEY, LABEL };
