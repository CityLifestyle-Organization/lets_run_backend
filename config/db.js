const mongoose = require("mongoose");

// Connects to the Let's Run database (MONGO_URI in .env).
// This is a SEPARATE database from the main City Lifestyle one - never put the
// old database address here. The database name is the last part of the URI,
// e.g.  mongodb+srv://user:pass@cluster/letsrun
const connectDB = async () => {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error("MONGO_URI is not set in .env");
    process.exit(1);
  }

  try {
    const conn = await mongoose.connect(uri);
    console.log(`MongoDB Connected: ${conn.connection.host}/${conn.connection.name}`);
  } catch (error) {
    console.error("MongoDB connection failed:", error.message);
    process.exit(1);
  }
};

module.exports = connectDB;
