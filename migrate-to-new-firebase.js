const { MongoClient } = require('mongodb');
const admin = require('firebase-admin');
require('dotenv').config();

// Initialize Firebase Admin with your NEW credentials (from your server.js)
const decodedKey = Buffer.from(process.env.FB_SERVICE_KEY, 'base64').toString('utf-8');
const serviceAccount = JSON.parse(decodedKey);

admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
});

// MongoDB connection
const uri = process.env.MONGODB_URI || `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@devloper-masrur.ljjckc4.mongodb.net/?retryWrites=true&w=majority&appName=Devloper-Masrur`;
const client = new MongoClient(uri);

async function migrateToNewFirebase() {
    try {
        await client.connect();
        console.log('✅ Connected to MongoDB');

        const db = client.db("zap_shift");
        const usersCollection = db.collection("users");
        const ridersCollection = db.collection("riders");
        const parcelsCollection = db.collection("parcels");
        const paymentHistoryCollection = db.collection("payment_history");

        // Get all users from MongoDB
        const mongoUsers = await usersCollection.find({}).toArray();
        console.log(`📊 Found ${mongoUsers.length} users in MongoDB`);

        let updatedCount = 0;
        let createdCount = 0;

        for (const mongoUser of mongoUsers) {
            const email = mongoUser.email;
            if (!email) continue;

            try {
                // Try to find user in NEW Firebase by email
                const firebaseUser = await admin.auth().getUserByEmail(email);
                console.log(`✅ Found ${email} in Firebase with UID: ${firebaseUser.uid}`);

                // Update MongoDB with new UID
                await usersCollection.updateOne(
                    { _id: mongoUser._id },
                    {
                        $set: {
                            uid: firebaseUser.uid,
                            migratedToNewFirebase: true,
                            migrationDate: new Date().toISOString(),
                            oldUid: mongoUser.uid
                        }
                    }
                );

                // Update related records with new UID
                await ridersCollection.updateMany(
                    { userId: mongoUser.uid },
                    { $set: { userId: firebaseUser.uid } }
                );

                await parcelsCollection.updateMany(
                    {
                        $or: [
                            { userEmail: email },
                            { senderEmail: email },
                            { receiverEmail: email }
                        ]
                    },
                    { $set: { userId: firebaseUser.uid } }
                );

                await paymentHistoryCollection.updateMany(
                    { userEmail: email },
                    { $set: { userId: firebaseUser.uid } }
                );

                updatedCount++;
                console.log(`🔄 Updated all records for ${email}`);

            } catch (error) {
                if (error.code === 'auth/user-not-found') {
                    console.log(`❌ User ${email} not found in Firebase - will be created on next login`);
                } else {
                    console.error(`❌ Error for ${email}:`, error.message);
                }
            }
        }

        console.log('\n🎉 Migration Summary:');
        console.log(`   ✅ Updated: ${updatedCount} users`);

        // Show admin users for verification
        const admins = await usersCollection.find({ role: 'admin' }).toArray();
        console.log('\n👑 Admin Users:');
        admins.forEach(admin => {
            console.log(`   - ${admin.email} (UID: ${admin.uid})`);
        });

    } finally {
        await client.close();
        await admin.app().delete();
        console.log('\n🔒 Connections closed');
    }
}

migrateToNewFirebase().catch(console.error);