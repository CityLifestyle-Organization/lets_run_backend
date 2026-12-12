// config/cityLifestyleDb.js
//
// Let's Run has its OWN database (MONGO_URI). The City Lifestyle Contact Book
// (collection "members") lives in the City Lifestyle database, so a SECOND
// connection is opened to it. Used to
//   - show the City Lifestyle contacts in the Let's Run Contact Book, and
//   - save imported / added contacts that are tagged "City Lifestyle" there.
//
// .env:
//   CITY_LIFESTYLE_MONGO_URI=mongodb+srv://user:pass@cluster/<city-lifestyle-db-name>
//
// Not set  -> City Lifestyle features are switched off, Let's Run works as before.
// Opened on first use (not at start-up): a wrong address never stops the server.
const mongoose = require("mongoose");

let connectionPromise = null;

const isCityLifestyleConfigured = () => Boolean(String(process.env.CITY_LIFESTYLE_MONGO_URI || "").trim());

const getCityLifestyleConnection = () => {
  if (!isCityLifestyleConfigured()) return null;

  if (!connectionPromise) {
    const connection = mongoose.createConnection(process.env.CITY_LIFESTYLE_MONGO_URI, {
      serverSelectionTimeoutMS: 8000,
    });
    connectionPromise = connection
      .asPromise()
      .then(() => {
        console.log(`[city-lifestyle] connected: ${connection.host}/${connection.name}`);
        return connection;
      })
      .catch((error) => {
        connectionPromise = null; // try again next time
        throw error;
      });
  }
  return connectionPromise;
};

module.exports = { getCityLifestyleConnection, isCityLifestyleConfigured };
