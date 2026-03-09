// server.js
const express = require('express');
const app = express();
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const cors = require('cors');
const port = process.env.PORT || 5000;
require('dotenv').config();
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const admin = require("firebase-admin");

// Middleware
app.use(cors());
app.use(express.json());

const decodedKey = Buffer.from(process.env.FB_SERVICE_KEY, 'base64').toString('utf-8');
const serviceAccount = JSON.parse(decodedKey); // ✅ Parse the JSON string

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});

// Get MongoDB URI from environment variables
const uri = process.env.MONGODB_URI || `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@devloper-masrur.ljjckc4.mongodb.net/?retryWrites=true&w=majority&appName=Devloper-Masrur`;

const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  }
});

async function run() {
  try {
    await client.connect();
    console.log("✅ Successfully connected to MongoDB!");

    const database = client.db("zap_shift");
    const parcelsCollection = database.collection("parcels");
    const usersCollection = database.collection("users");
    const ridersCollection = database.collection("riders");
    const paymentHistoryCollection = database.collection("payment_history");

    // Create indexes for riders collection
    await ridersCollection.createIndex({ userId: 1 }, { unique: true });
    await ridersCollection.createIndex({ status: 1 });
    await ridersCollection.createIndex({ drivingLicense: 1 }, { unique: true });
    await ridersCollection.createIndex({ nid: 1 }, { unique: true });
    await ridersCollection.createIndex({ bikeRegistration: 1 }, { unique: true });
    await ridersCollection.createIndex({ region: 1 });
    await ridersCollection.createIndex({ appliedAt: -1 });
    await ridersCollection.createIndex({ district: 1 });

    //custom middleware
    const verifyFBToken = async (req, res, next) => {
      console.log('header in middleware', req.headers);
      const authHeader = req.headers.authorization;

      if (!authHeader) {
        return res.status(401).json({
          success: false,
          message: 'Authorization header missing'
        });
      }

      const token = authHeader.split(' ')[1];
      if (!token) {
        return res.status(401).json({
          success: false,
          message: 'Token missing'
        });
      }

      //verify token
      try {
        const decodedToken = await admin.auth().verifyIdToken(token);
        console.log('decodedToken', decodedToken);
        req.user = decodedToken;
        next();
      } catch (error) {
        console.error('Error verifying token:', error);
        res.status(403).json({
          success: false,
          message: 'unauthorized access'
        });
      }
    }

    const verifyAdmin = async (req, res, next) => {
      const email = req.user.email;
      const user = await usersCollection.findOne({ email });
      if (user && user.role === 'admin') {
        next();
      } else {
        res.status(403).json({
          success: false,
          message: 'unauthorized access'
        });
      }
    }

    // ==================== ROUTES ====================

    app.get('/', (req, res) => {
      res.json({
        message: 'Server is running! 🚀',
        status: 'active'
      });
    });

    // GET /user - Get current user data
    app.get('/user', verifyFBToken, async (req, res) => {
      try {
        const { email } = req.user;
        console.log('📋 Fetching user data for:', email);
        const user = await usersCollection.findOne({ email });

        if (!user) {
          return res.status(404).json({
            success: false,
            message: 'User not found'
          });
        }

        res.json({
          success: true,
          data: user
        });
      } catch (error) {
        console.error("❌ Error fetching user:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // POST /users - Create a new user (or return existing)
    app.post('/users', async (req, res) => {
      try {
        const userData = req.body;
        const { email, uid } = userData;

        console.log("📝 Creating/finding user with data:", userData);

        const existingUser = await usersCollection.findOne({
          $or: [
            { email: email },
            { uid: uid }
          ]
        });

        if (existingUser) {
          console.log("✅ User already exists:", existingUser._id);
          return res.status(200).json({
            success: true,
            message: 'User already exists',
            data: existingUser
          });
        }

        const finalUserData = {
          ...userData,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };

        const result = await usersCollection.insertOne(finalUserData);
        const insertedUser = {
          _id: result.insertedId,
          ...finalUserData
        };

        console.log("✅ User created successfully:", insertedUser._id);
        res.status(201).json({
          success: true,
          message: 'User created successfully',
          data: insertedUser
        });
      } catch (error) {
        console.error("❌ Error creating user:", error);
        res.status(500).json({
          success: false,
          message: 'Internal server error',
          error: error.message
        });
      }
    });

    app.patch('/users/:uid', verifyFBToken, async (req, res) => {
      try {
        const { uid } = req.params;
        const updateData = req.body;

        delete updateData._id;
        delete updateData.uid;
        delete updateData.createdAt;

        const result = await usersCollection.updateOne(
          { uid: uid },
          {
            $set: {
              ...updateData,
              updatedAt: new Date().toISOString()
            }
          }
        );

        if (result.matchedCount === 1) {
          const updatedUser = await usersCollection.findOne({ uid: uid });
          res.json({
            success: true,
            message: 'User updated successfully',
            data: updatedUser,
            modifiedCount: result.modifiedCount
          });
        } else {
          res.status(404).json({
            success: false,
            message: 'User not found'
          });
        }
      } catch (error) {
        console.error("❌ Error updating user:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // GET /parcels - Get parcels for logged in user
    app.get('/parcels', async (req, res) => {
      try {
        const { email } = req.query;
        if (!email) {
          return res.json({
            success: false,
            count: 0,
            data: [],
            message: 'Email parameter is required'
          });
        }

        let query;
        if (email === 'anonymous') {
          query = {
            $or: [
              { userEmail: 'anonymous' },
              { userEmail: { $exists: false } }
            ]
          };
        } else {
          query = {
            $or: [
              { senderEmail: email },
              { userEmail: email },
              { receiverEmail: email }
            ]
          };
        }

        const parcels = await parcelsCollection.find(query).toArray();

        res.json({
          success: true,
          count: parcels.length,
          data: parcels,
          queryEmail: email,
          timestamp: new Date().toISOString()
        });
      } catch (error) {
        console.error("Error fetching parcels:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // POST /parcels - Create a new parcel
    app.post('/parcels', async (req, res) => {
      try {
        const parcelData = req.body;

        const finalParcelData = {
          ...parcelData,
          paymentStatus: parcelData.paymentStatus || 'pending',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          status: 'pending',
          statusHistory: [{
            status: 'pending',
            timestamp: new Date().toISOString(),
            note: 'Parcel created'
          }]
        };

        const result = await parcelsCollection.insertOne(finalParcelData);
        const createdParcel = await parcelsCollection.findOne({ _id: result.insertedId });

        res.json({
          success: true,
          message: 'Parcel created successfully!',
          data: createdParcel,
          parcelId: result.insertedId,
          trackingId: finalParcelData.trackingId
        });
      } catch (error) {
        console.error("Error saving parcel:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // PATCH /parcels/:id/payment - Update payment status
    app.patch('/parcels/:id/payment', async (req, res) => {
      try {
        const { id } = req.params;
        const { email, paymentStatus, paymentMethod, paidAt } = req.body;

        const parcel = await parcelsCollection.findOne({
          _id: new ObjectId(id)
        });

        if (!parcel) {
          return res.status(404).json({
            success: false,
            message: 'Parcel not found'
          });
        }

        const updateData = {
          paymentStatus: paymentStatus || 'pending',
          updatedAt: new Date().toISOString()
        };

        if (paymentMethod) {
          updateData.paymentMethod = paymentMethod;
        }

        if (paymentStatus === 'paid') {
          updateData.paidAt = paidAt || new Date().toISOString();
          updateData.status = 'confirmed';
          updateData.$push = {
            statusHistory: {
              status: 'confirmed',
              timestamp: new Date().toISOString(),
              note: 'Payment confirmed'
            }
          };
        }

        const result = await parcelsCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: updateData }
        );

        if (result.modifiedCount === 1) {
          const updatedParcel = await parcelsCollection.findOne({ _id: new ObjectId(id) });
          res.json({
            success: true,
            message: 'Payment status updated successfully',
            data: updatedParcel
          });
        } else {
          res.status(400).json({
            success: false,
            message: 'Failed to update payment status'
          });
        }
      } catch (error) {
        console.error("Error updating payment:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    app.patch('/parcels/:id/cancel', async (req, res) => {
      try {
        const { id } = req.params;
        const { email } = req.body;

        const parcel = await parcelsCollection.findOne({
          _id: new ObjectId(id)
        });

        if (!parcel) {
          return res.status(404).json({
            success: false,
            message: 'Parcel not found'
          });
        }

        const allowedEmails = [
          parcel.userEmail,
          parcel.senderEmail,
          parcel.receiverEmail
        ].filter(e => e && e !== 'anonymous' && e !== 'anonymous@example.com');

        if (!allowedEmails.includes(email)) {
          return res.status(403).json({
            success: false,
            message: `Unauthorized to cancel this parcel.`
          });
        }

        if (parcel.status !== 'pending') {
          return res.status(400).json({
            success: false,
            message: `Only pending parcels can be cancelled. Current status: ${parcel.status}`
          });
        }

        if (parcel.paymentStatus === 'paid') {
          return res.status(400).json({
            success: false,
            message: 'Cannot cancel paid parcels'
          });
        }

        const updateData = {
          status: 'cancelled',
          updatedAt: new Date().toISOString(),
          cancelledAt: new Date().toISOString()
        };

        updateData.$push = {
          statusHistory: {
            status: 'cancelled',
            timestamp: new Date().toISOString(),
            note: 'Parcel cancelled by user'
          }
        };

        const result = await parcelsCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: updateData }
        );

        if (result.modifiedCount === 1) {
          const updatedParcel = await parcelsCollection.findOne({ _id: new ObjectId(id) });
          res.json({
            success: true,
            message: 'Parcel cancelled successfully',
            data: updatedParcel
          });
        } else {
          res.status(400).json({
            success: false,
            message: 'Failed to cancel parcel'
          });
        }
      } catch (error) {
        console.error("❌ Error cancelling parcel:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    app.delete('/parcels/:id', async (req, res) => {
      try {
        const { id } = req.params;
        const { email } = req.body;

        const parcel = await parcelsCollection.findOne({
          _id: new ObjectId(id)
        });

        if (!parcel) {
          return res.status(404).json({
            success: false,
            message: 'Parcel not found'
          });
        }

        const allowedEmails = [
          parcel.userEmail,
          parcel.senderEmail,
          parcel.receiverEmail
        ].filter(e => e && e !== 'anonymous' && e !== 'anonymous@example.com');

        if (!allowedEmails.includes(email)) {
          return res.status(403).json({
            success: false,
            message: `Unauthorized to delete this parcel.`
          });
        }

        if (parcel.status !== 'cancelled') {
          return res.status(400).json({
            success: false,
            message: `Only cancelled parcels can be deleted. Current status: ${parcel.status}`
          });
        }

        const result = await parcelsCollection.deleteOne({
          _id: new ObjectId(id)
        });

        if (result.deletedCount === 1) {
          res.json({
            success: true,
            message: 'Parcel deleted successfully',
            deletedParcel: {
              trackingId: parcel.trackingId,
              parcelName: parcel.parcelName
            }
          });
        } else {
          res.status(400).json({
            success: false,
            message: 'Failed to delete parcel'
          });
        }
      } catch (error) {
        console.error("❌ Error deleting parcel:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // PATCH /parcels/:id/status - Update parcel status
    app.patch('/parcels/:id/status', verifyFBToken, async (req, res) => {
      try {
        const { id } = req.params;
        const { status, notes } = req.body;
        const { email, uid } = req.user;

        const parcel = await parcelsCollection.findOne({
          _id: new ObjectId(id)
        });

        if (!parcel) {
          return res.status(404).json({
            success: false,
            message: 'Parcel not found'
          });
        }

        const isAdmin = await usersCollection.findOne({ email, role: 'admin' });
        const isAssignedRider = parcel.assignedRiderId === uid;

        if (!isAdmin && !isAssignedRider) {
          return res.status(403).json({
            success: false,
            message: 'Unauthorized to update this parcel'
          });
        }

        const updateData = {
          status: status,
          updatedAt: new Date().toISOString()
        };

        updateData.$push = {
          statusHistory: {
            status,
            timestamp: new Date().toISOString(),
            note: notes || `Status updated to ${status}`,
            updatedBy: email
          }
        };

        const result = await parcelsCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: updateData }
        );

        if (result.modifiedCount === 1) {
          const updatedParcel = await parcelsCollection.findOne({ _id: new ObjectId(id) });
          res.json({
            success: true,
            message: 'Parcel status updated successfully',
            data: updatedParcel
          });
        } else {
          res.status(400).json({
            success: false,
            message: 'Failed to update parcel status'
          });
        }
      } catch (error) {
        console.error("Error updating parcel status:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // GET /parcels/:id - Get single parcel
    app.get('/parcels/:id', async (req, res) => {
      try {
        const { id } = req.params;
        const parcel = await parcelsCollection.findOne({ _id: new ObjectId(id) });

        if (!parcel) {
          return res.status(404).json({
            success: false,
            message: 'Parcel not found'
          });
        }

        res.json({
          success: true,
          data: parcel
        });
      } catch (error) {
        console.error("Error fetching parcel:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // DEBUG: Get all parcels in database
    app.get('/debug/all-parcels', async (req, res) => {
      try {
        const parcels = await parcelsCollection.find({}).toArray();
        const summary = parcels.map(p => ({
          id: p._id,
          trackingId: p.trackingId,
          senderEmail: p.senderEmail,
          userEmail: p.userEmail,
          receiverEmail: p.receiverEmail,
          parcelName: p.parcelName,
          status: p.status,
          paymentStatus: p.paymentStatus,
          price: p.price,
          createdAt: p.createdAt
        }));

        res.json({
          success: true,
          total: parcels.length,
          data: summary,
          timestamp: new Date().toISOString()
        });
      } catch (error) {
        res.status(500).json({ success: false, error: error.message });
      }
    });

    //payment checkout
    app.post('/create-checkout-session', async (req, res) => {
      try {
        const { amountInCents, parcelId, userEmail } = req.body;

        if (!amountInCents || !parcelId || !userEmail) {
          return res.status(400).json({
            success: false,
            error: 'Missing required fields: amountInCents, parcelId, userEmail'
          });
        }

        const parcel = await parcelsCollection.findOne({
          _id: new ObjectId(parcelId)
        });

        if (!parcel) {
          return res.status(404).json({
            success: false,
            error: 'Parcel not found'
          });
        }

        const paymentIntent = await stripe.paymentIntents.create({
          amount: amountInCents,
          currency: "usd",
          payment_method_types: ["card"],
          metadata: {
            parcelId: parcelId,
            trackingId: parcel.trackingId,
            userEmail: userEmail,
            parcelName: parcel.parcelName
          }
        });

        res.json({
          success: true,
          clientSecret: paymentIntent.client_secret,
          paymentIntentId: paymentIntent.id
        });
      } catch (error) {
        console.error("❌ Stripe API Error:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // ==================== PAYMENT HISTORY ENDPOINTS ====================

    // GET /payment-history - Get payment history for user
    app.get('/payment-history', verifyFBToken, async (req, res) => {
      try {
        const { email } = req.query;

        if (!email) {
          return res.status(400).json({
            success: false,
            message: 'Email parameter is required'
          });
        }

        const payments = await paymentHistoryCollection.find({
          userEmail: email
        })
          .sort({ transactionDate: -1 })
          .toArray();

        const paymentsWithDetails = await Promise.all(
          payments.map(async (payment) => {
            let parcelDetails = null;

            if (payment.parcelId) {
              try {
                parcelDetails = await parcelsCollection.findOne({
                  _id: new ObjectId(payment.parcelId)
                });
              } catch (err) {
                console.log("Could not fetch parcel details:", err.message);
              }
            }

            return {
              ...payment,
              parcelDetails: parcelDetails ? {
                trackingId: parcelDetails.trackingId,
                parcelName: parcelDetails.parcelName,
                status: parcelDetails.status
              } : null
            };
          })
        );

        res.json({
          success: true,
          count: payments.length,
          data: paymentsWithDetails
        });
      } catch (error) {
        console.error("❌ Error fetching payment history:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // GET /payment-history/:id - Get single payment record
    app.get('/payment-history/:id', async (req, res) => {
      try {
        const { id } = req.params;

        const payment = await paymentHistoryCollection.findOne({
          _id: new ObjectId(id)
        });

        if (!payment) {
          return res.status(404).json({
            success: false,
            message: 'Payment record not found'
          });
        }

        res.json({
          success: true,
          data: payment
        });
      } catch (error) {
        console.error("❌ Error fetching payment record:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // POST /confirm-payment - Confirm payment and update records
    app.post('/confirm-payment', async (req, res) => {
      try {
        const {
          paymentIntentId,
          parcelId,
          userEmail,
          paymentMethod = 'card'
        } = req.body;

        const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);

        if (paymentIntent.status !== 'succeeded') {
          return res.status(400).json({
            success: false,
            message: `Payment not succeeded. Status: ${paymentIntent.status}`
          });
        }

        const parcel = await parcelsCollection.findOne({
          _id: new ObjectId(parcelId)
        });

        if (!parcel) {
          return res.status(404).json({
            success: false,
            message: 'Parcel not found'
          });
        }

        const updateResult = await parcelsCollection.updateOne(
          { _id: new ObjectId(parcelId) },
          {
            $set: {
              paymentStatus: 'paid',
              paymentMethod: paymentMethod,
              paidAt: new Date().toISOString(),
              updatedAt: new Date().toISOString()
            }
          }
        );

        const paymentHistoryData = {
          paymentIntentId: paymentIntentId,
          parcelId: parcelId,
          userEmail: userEmail,
          trackingId: parcel.trackingId,
          amount: paymentIntent.amount / 100,
          paymentMethod: paymentMethod,
          status: 'success',
          stripePaymentId: paymentIntentId,
          transactionDate: new Date().toISOString(),
          metadata: {
            parcelName: parcel.parcelName,
            receiverName: parcel.receiverName,
            receiverPhone: parcel.receiverPhone
          }
        };

        const historyResult = await paymentHistoryCollection.insertOne(paymentHistoryData);

        res.json({
          success: true,
          message: 'Payment confirmed and records updated',
          data: {
            paymentIntent: paymentIntent,
            parcelId: parcelId,
            paymentHistoryId: historyResult.insertedId
          }
        });
      } catch (error) {
        console.error("❌ Error confirming payment:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // ==================== ADMIN PARCEL MANAGEMENT ENDPOINTS ====================

    // GET /admin/parcels - Get all parcels with filters (admin only)
    app.get('/admin/parcels', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { status, search, district, paymentMethod } = req.query;

        let query = {};

        if (status && status !== 'all') {
          query.status = status;
        }

        if (district && district !== 'all') {
          query.receiverDistrict = district;
        }

        if (paymentMethod && paymentMethod !== 'all') {
          query.paymentMethod = paymentMethod;
        }

        if (search) {
          query.$or = [
            { trackingId: { $regex: search, $options: 'i' } },
            { parcelName: { $regex: search, $options: 'i' } },
            { receiverName: { $regex: search, $options: 'i' } },
            { senderName: { $regex: search, $options: 'i' } }
          ];
        }

        const parcels = await parcelsCollection.find(query)
          .sort({ createdAt: -1 })
          .toArray();

        const parcelsWithRiderDetails = await Promise.all(
          parcels.map(async (parcel) => {
            if (parcel.assignedRiderId) {
              try {
                const rider = await ridersCollection.findOne({
                  $or: [
                    { userId: parcel.assignedRiderId },
                    { _id: new ObjectId(parcel.assignedRiderId) }
                  ]
                });
                return {
                  ...parcel,
                  riderDetails: rider ? {
                    name: rider.name,
                    phone: rider.phone,
                    email: rider.email,
                    id: rider._id,
                    status: rider.status
                  } : null
                };
              } catch (err) {
                console.error('Error fetching rider:', err);
                return parcel;
              }
            }
            return parcel;
          })
        );

        res.json({
          success: true,
          count: parcelsWithRiderDetails.length,
          data: parcelsWithRiderDetails
        });
      } catch (error) {
        console.error("❌ Error fetching admin parcels:", error);
        res.status(500).json({
          success: false,
          error: error.message,
          stack: error.stack
        });
      }
    });

    // GET /admin/districts - Get all districts for filtering (admin only)
    app.get('/admin/districts', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const districts = await parcelsCollection.distinct('receiverDistrict');
        res.json({
          success: true,
          data: districts.filter(d => d).sort()
        });
      } catch (error) {
        console.error("❌ Error fetching districts:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // PATCH /admin/parcels/:id/assign-rider - Assign rider to parcel (admin only)
    app.patch('/admin/parcels/:id/assign-rider', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { id } = req.params;
        const { riderId } = req.body;

        if (!riderId) {
          return res.status(400).json({
            success: false,
            message: 'riderId is required'
          });
        }

        const parcel = await parcelsCollection.findOne({
          _id: new ObjectId(id)
        });

        if (!parcel) {
          return res.status(404).json({
            success: false,
            message: 'Parcel not found'
          });
        }

        let rider = null;

        try {
          rider = await ridersCollection.findOne({ _id: new ObjectId(riderId) });
        } catch (e) {
          console.log('Not a valid ObjectId, trying string comparison');
        }

        if (!rider) {
          rider = await ridersCollection.findOne({ userId: riderId });
        }

        if (!rider) {
          rider = await ridersCollection.findOne({ _id: riderId });
        }

        if (!rider) {
          return res.status(404).json({
            success: false,
            message: 'Rider not found'
          });
        }

        if (rider.status !== 'active') {
          return res.status(400).json({
            success: false,
            message: `Rider is not active. Current status: ${rider.status}`
          });
        }

        const existingAssignment = await parcelsCollection.findOne({
          _id: { $ne: new ObjectId(id) },
          $or: [
            { assignedRiderId: rider.userId || rider._id.toString() },
            { assignedRiderId: rider._id.toString() }
          ],
          status: { $in: ['assigned', 'picked-up', 'in-transit', 'out-for-delivery'] }
        });

        if (existingAssignment) {
          return res.status(400).json({
            success: false,
            message: 'Rider is already assigned to another active parcel'
          });
        }

        const riderIdToStore = rider.userId || rider._id.toString();

        const result = await parcelsCollection.updateOne(
          { _id: new ObjectId(id) },
          {
            $set: {
              assignedRiderId: riderIdToStore,
              assignedRiderName: rider.name,
              assignedRiderPhone: rider.phone,
              assignedRiderEmail: rider.email,
              status: 'assigned',
              updatedAt: new Date().toISOString(),
              assignedAt: new Date().toISOString()
            },
            $push: {
              statusHistory: {
                status: 'assigned',
                timestamp: new Date().toISOString(),
                note: `Assigned to rider: ${rider.name}`,
                updatedBy: req.user.email
              }
            }
          }
        );

        if (result.modifiedCount === 1) {
          const updatedParcel = await parcelsCollection.findOne({ _id: new ObjectId(id) });
          res.json({
            success: true,
            message: 'Rider assigned successfully',
            data: updatedParcel
          });
        } else {
          res.status(400).json({
            success: false,
            message: 'Failed to assign rider'
          });
        }
      } catch (error) {
        console.error("❌ Error assigning rider:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // PATCH /admin/parcels/:id/status - Update parcel status (admin only)
    app.patch('/admin/parcels/:id/status', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { id } = req.params;
        const { status, notes } = req.body;

        const validStatuses = ['pending', 'confirmed', 'assigned', 'picked-up', 'in-transit', 'out-for-delivery', 'delivered', 'failed', 'cancelled'];

        if (!validStatuses.includes(status)) {
          return res.status(400).json({
            success: false,
            message: 'Invalid status'
          });
        }

        const parcel = await parcelsCollection.findOne({
          _id: new ObjectId(id)
        });

        if (!parcel) {
          return res.status(404).json({
            success: false,
            message: 'Parcel not found'
          });
        }

        const updateData = {
          status,
          updatedAt: new Date().toISOString()
        };

        if (status === 'confirmed') updateData.confirmedAt = new Date().toISOString();
        if (status === 'picked-up') updateData.pickedUpAt = new Date().toISOString();
        if (status === 'in-transit') updateData.inTransitAt = new Date().toISOString();
        if (status === 'out-for-delivery') updateData.outForDeliveryAt = new Date().toISOString();
        if (status === 'delivered') updateData.deliveredAt = new Date().toISOString();
        if (status === 'failed') updateData.failedAt = new Date().toISOString();
        if (status === 'cancelled') updateData.cancelledAt = new Date().toISOString();

        updateData.$push = {
          statusHistory: {
            status,
            timestamp: new Date().toISOString(),
            note: notes || `Status updated to ${status}`,
            updatedBy: req.user.email
          }
        };

        const result = await parcelsCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: updateData }
        );

        if (result.modifiedCount === 1) {
          const updatedParcel = await parcelsCollection.findOne({ _id: new ObjectId(id) });
          res.json({
            success: true,
            message: 'Parcel status updated successfully',
            data: updatedParcel
          });
        } else {
          res.status(400).json({
            success: false,
            message: 'Failed to update parcel status'
          });
        }
      } catch (error) {
        console.error("❌ Error updating parcel status:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // ==================== RIDER MANAGEMENT ENDPOINTS ====================

    // POST /riders - Apply to become a rider (any authenticated user)
    app.post('/riders', verifyFBToken, async (req, res) => {
      try {
        const riderData = req.body;
        const { uid, email, name } = req.user;

        const existingRider = await ridersCollection.findOne({ userId: uid });

        if (existingRider) {
          return res.status(400).json({
            success: false,
            message: 'You have already submitted a rider application'
          });
        }

        const duplicateLicense = await ridersCollection.findOne({
          drivingLicense: riderData.drivingLicense
        });

        if (duplicateLicense) {
          return res.status(400).json({
            success: false,
            message: 'Driving license number already registered'
          });
        }

        const duplicateNID = await ridersCollection.findOne({
          nid: riderData.nid
        });

        if (duplicateNID) {
          return res.status(400).json({
            success: false,
            message: 'NID number already registered'
          });
        }

        const duplicateRegistration = await ridersCollection.findOne({
          bikeRegistration: riderData.bikeRegistration
        });

        if (duplicateRegistration) {
          return res.status(400).json({
            success: false,
            message: 'Bike registration number already registered'
          });
        }

        const finalRiderData = {
          ...riderData,
          userId: uid,
          userEmail: email,
          name: name || riderData.name,
          email: email,
          phone: riderData.phone || '',
          status: 'pending',
          appliedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          documentsVerified: false,
          backgroundCheck: false,
          adminNotes: '',
          currentDeliveries: 0,
          totalDeliveries: 0
        };

        const result = await ridersCollection.insertOne(finalRiderData);
        const insertedRider = {
          _id: result.insertedId,
          ...finalRiderData
        };

        res.status(201).json({
          success: true,
          message: 'Rider application submitted successfully',
          data: insertedRider
        });
      } catch (error) {
        console.error("❌ Error creating rider application:", error);
        res.status(500).json({
          success: false,
          message: 'Internal server error',
          error: error.message
        });
      }
    });

    // GET /riders/my-application - Get current user's rider application (user level)
    app.get('/riders/my-application', verifyFBToken, async (req, res) => {
      try {
        const { uid } = req.user;
        const rider = await ridersCollection.findOne({ userId: uid });
        res.json({
          success: true,
          data: rider || null
        });
      } catch (error) {
        console.error("❌ Error fetching my rider application:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // GET /riders - Get all riders with filters (admin only)
    app.get('/riders', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { status, district, region, type } = req.query;

        let query = {};

        if (type === 'available') {
          query.status = 'active';
        } else if (status && status !== 'all') {
          query.status = status;
        }

        if (district && district !== 'all') {
          query.district = district;
        }

        if (region) {
          query.region = region;
        }

        const riders = await ridersCollection.find(query)
          .sort({ appliedAt: -1 })
          .toArray();

        const ridersWithDeliveryCount = await Promise.all(
          riders.map(async (rider) => {
            const riderId = rider.userId || rider._id.toString();

            const activeDeliveries = await parcelsCollection.countDocuments({
              $or: [
                { assignedRiderId: riderId },
                { assignedRiderId: rider._id.toString() }
              ],
              status: { $in: ['assigned', 'picked-up', 'in-transit', 'out-for-delivery'] }
            });

            return {
              ...rider,
              activeDeliveries
            };
          })
        );

        res.json({
          success: true,
          count: riders.length,
          data: ridersWithDeliveryCount
        });
      } catch (error) {
        console.error("❌ Error fetching riders:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // GET /riders/:id - Get single rider (admin only)
    app.get('/riders/:id', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { id } = req.params;

        let rider = null;

        try {
          rider = await ridersCollection.findOne({ _id: new ObjectId(id) });
        } catch (e) {
          console.log('Not a valid ObjectId');
        }

        if (!rider) {
          rider = await ridersCollection.findOne({ userId: id });
        }

        if (!rider) {
          return res.status(404).json({
            success: false,
            message: 'Rider not found'
          });
        }

        const riderId = rider.userId || rider._id.toString();

        const activeDeliveries = await parcelsCollection.find({
          $or: [
            { assignedRiderId: riderId },
            { assignedRiderId: rider._id.toString() }
          ],
          status: { $in: ['assigned', 'picked-up', 'in-transit', 'out-for-delivery'] }
        }).toArray();

        const deliveryHistory = await parcelsCollection.find({
          $or: [
            { assignedRiderId: riderId },
            { assignedRiderId: rider._id.toString() }
          ],
          status: { $in: ['delivered', 'failed', 'cancelled'] }
        }).sort({ updatedAt: -1 }).limit(10).toArray();

        res.json({
          success: true,
          data: {
            ...rider,
            activeDeliveries,
            deliveryHistory
          }
        });
      } catch (error) {
        console.error("❌ Error fetching rider:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // PATCH /riders/:id - Update rider status (admin only)
    app.patch('/riders/:id', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { id } = req.params;
        const { status, adminNotes } = req.body;
        const { email } = req.user;

        let rider = null;
        try {
          rider = await ridersCollection.findOne({ _id: new ObjectId(id) });
        } catch (e) {
          console.log('Not a valid ObjectId');
        }

        if (!rider) {
          rider = await ridersCollection.findOne({ userId: id });
        }

        if (!rider) {
          return res.status(404).json({
            success: false,
            message: 'Rider not found'
          });
        }

        const validStatuses = ['pending', 'active', 'inactive', 'rejected'];
        if (status && !validStatuses.includes(status)) {
          return res.status(400).json({
            success: false,
            message: `Invalid status. Must be one of: ${validStatuses.join(', ')}`
          });
        }

        const updateData = {
          updatedAt: new Date().toISOString()
        };

        if (status) {
          updateData.status = status;

          if (status === 'active') {
            updateData.activatedAt = new Date().toISOString();
            updateData.reviewedAt = new Date().toISOString();

            await usersCollection.updateOne(
              { email: rider.userEmail },
              {
                $set: {
                  role: 'rider',
                  updatedAt: new Date().toISOString()
                }
              }
            );
          } else if (status === 'rejected' || status === 'inactive') {
            updateData.reviewedAt = new Date().toISOString();

            await usersCollection.updateOne(
              { email: rider.userEmail },
              {
                $set: {
                  role: 'user',
                  updatedAt: new Date().toISOString()
                }
              }
            );
          }
        }

        if (adminNotes !== undefined) {
          updateData.adminNotes = adminNotes;
        }

        const result = await ridersCollection.updateOne(
          { _id: rider._id },
          { $set: updateData }
        );

        if (result.modifiedCount === 1) {
          const updatedRider = await ridersCollection.findOne({ _id: rider._id });
          res.json({
            success: true,
            message: 'Rider updated successfully',
            data: updatedRider
          });
        } else {
          res.status(400).json({
            success: false,
            message: 'Failed to update rider'
          });
        }
      } catch (error) {
        console.error("❌ Error updating rider:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // DELETE /riders/:id - Delete rider (admin only)
    app.delete('/riders/:id', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { id } = req.params;

        let rider = null;

        try {
          rider = await ridersCollection.findOne({ _id: new ObjectId(id) });
        } catch (e) {
          console.log('Not a valid ObjectId');
        }

        if (!rider) {
          rider = await ridersCollection.findOne({ userId: id });
        }

        if (!rider) {
          return res.status(404).json({
            success: false,
            message: 'Rider not found'
          });
        }

        const riderId = rider.userId || rider._id.toString();

        const activeDeliveries = await parcelsCollection.countDocuments({
          $or: [
            { assignedRiderId: riderId },
            { assignedRiderId: rider._id.toString() }
          ],
          status: { $in: ['assigned', 'picked-up', 'in-transit', 'out-for-delivery'] }
        });

        if (activeDeliveries > 0) {
          return res.status(400).json({
            success: false,
            message: 'Cannot delete rider with active deliveries'
          });
        }

        const result = await ridersCollection.deleteOne({
          _id: rider._id
        });

        if (result.deletedCount === 1) {
          res.json({
            success: true,
            message: 'Rider deleted successfully',
            deletedRider: {
              name: rider.name,
              email: rider.email,
              status: rider.status
            }
          });
        } else {
          res.status(400).json({
            success: false,
            message: 'Failed to delete rider'
          });
        }
      } catch (error) {
        console.error("❌ Error deleting rider:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // GET /riders/stats - Get rider statistics (admin only)
    app.get('/riders/stats', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const [total, pending, active, inactive, rejected] = await Promise.all([
          ridersCollection.countDocuments({}),
          ridersCollection.countDocuments({ status: 'pending' }),
          ridersCollection.countDocuments({ status: 'active' }),
          ridersCollection.countDocuments({ status: 'inactive' }),
          ridersCollection.countDocuments({ status: 'rejected' })
        ]);

        const oneWeekAgo = new Date();
        oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);

        const recentApplications = await ridersCollection.countDocuments({
          appliedAt: { $gte: oneWeekAgo.toISOString() }
        });

        const regionStats = await ridersCollection.aggregate([
          { $group: { _id: "$region", count: { $sum: 1 } } },
          { $sort: { count: -1 } }
        ]).toArray();

        const activeDeliveries = await parcelsCollection.countDocuments({
          status: { $in: ['assigned', 'picked-up', 'in-transit', 'out-for-delivery'] }
        });

        res.json({
          success: true,
          data: {
            total,
            byStatus: {
              pending,
              active,
              inactive,
              rejected
            },
            recentApplications,
            regionStats,
            activeDeliveries,
            calculatedAt: new Date().toISOString()
          }
        });
      } catch (error) {
        console.error("❌ Error getting rider stats:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // PATCH /riders/:id/verify-documents - Verify rider documents (admin only)
    app.patch('/riders/:id/verify-documents', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { id } = req.params;
        const { documentsVerified, backgroundCheck } = req.body;

        let rider = null;

        try {
          rider = await ridersCollection.findOne({ _id: new ObjectId(id) });
        } catch (e) {
          console.log('Not a valid ObjectId');
        }

        if (!rider) {
          rider = await ridersCollection.findOne({ userId: id });
        }

        if (!rider) {
          return res.status(404).json({
            success: false,
            message: 'Rider not found'
          });
        }

        const updateData = {
          updatedAt: new Date().toISOString()
        };

        if (documentsVerified !== undefined) {
          updateData.documentsVerified = documentsVerified;
        }

        if (backgroundCheck !== undefined) {
          updateData.backgroundCheck = backgroundCheck;
        }

        const result = await ridersCollection.updateOne(
          { _id: rider._id },
          { $set: updateData }
        );

        if (result.modifiedCount === 1) {
          const updatedRider = await ridersCollection.findOne({ _id: rider._id });
          res.json({
            success: true,
            message: 'Rider documents updated successfully',
            data: updatedRider
          });
        } else {
          res.status(400).json({
            success: false,
            message: 'Failed to update rider documents'
          });
        }
      } catch (error) {
        console.error("❌ Error verifying rider documents:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // =============== PUBLIC TRACKING ENDPOINT ==================

    // GET /track/:trackingId - Public tracking endpoint (no auth required)
    app.get('/track/:trackingId', async (req, res) => {
      try {
        const { trackingId } = req.params;

        const parcel = await parcelsCollection.findOne({ trackingId });

        if (!parcel) {
          return res.status(404).json({
            success: false,
            message: 'Parcel not found'
          });
        }

        const trackingInfo = {
          trackingId: parcel.trackingId,
          parcelName: parcel.parcelName,
          status: parcel.status,
          currentLocation: parcel.currentLocation || 'Processing Center',
          estimatedDelivery: parcel.estimatedDelivery,
          statusHistory: parcel.statusHistory || [],
          senderName: parcel.senderName,
          receiverName: parcel.receiverName,
          receiverAddress: parcel.receiverAddress,
          receiverDistrict: parcel.receiverDistrict,
          timeline: [
            { status: 'Order Placed', date: parcel.createdAt, completed: true },
            { status: 'Payment Confirmed', date: parcel.paidAt || null, completed: !!parcel.paidAt },
            { status: 'Assigned to Rider', date: parcel.assignedAt || null, completed: !!parcel.assignedAt },
            { status: 'Picked Up', date: parcel.pickedUpAt || null, completed: !!parcel.pickedUpAt },
            { status: 'In Transit', date: parcel.inTransitAt || null, completed: !!parcel.inTransitAt },
            { status: 'Out for Delivery', date: parcel.outForDeliveryAt || null, completed: !!parcel.outForDeliveryAt },
            { status: 'Delivered', date: parcel.deliveredAt || null, completed: !!parcel.deliveredAt }
          ]
        };

        res.json({
          success: true,
          data: trackingInfo
        });
      } catch (error) {
        console.error("❌ Error tracking parcel:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // GET /admin/tracking - Get all parcels with tracking info (admin only)
    app.get('/admin/tracking', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { status, search, district } = req.query;

        let query = {};

        if (status && status !== 'all') {
          query.status = status;
        }

        if (district && district !== 'all') {
          query.receiverDistrict = district;
        }

        if (search) {
          query.$or = [
            { trackingId: { $regex: search, $options: 'i' } },
            { parcelName: { $regex: search, $options: 'i' } },
            { receiverName: { $regex: search, $options: 'i' } }
          ];
        }

        const parcels = await parcelsCollection.find(query)
          .sort({ createdAt: -1 })
          .toArray();

        const parcelsWithDetails = await Promise.all(
          parcels.map(async (parcel) => {
            let riderDetails = null;
            if (parcel.assignedRiderId) {
              const rider = await ridersCollection.findOne({
                $or: [
                  { userId: parcel.assignedRiderId },
                  { _id: new ObjectId(parcel.assignedRiderId) }
                ]
              });
              if (rider) {
                riderDetails = {
                  name: rider.name,
                  phone: rider.phone,
                  email: rider.email
                };
              }
            }
            return {
              ...parcel,
              riderDetails
            };
          })
        );

        res.json({
          success: true,
          count: parcelsWithDetails.length,
          data: parcelsWithDetails
        });
      } catch (error) {
        console.error("❌ Error fetching tracking data:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // =============== RIDER DELIVERY SYSTEM ENDPOINTS ==================

    // GET /rider/deliveries/assigned - Get all assigned deliveries for rider
    app.get('/rider/deliveries/assigned', verifyFBToken, async (req, res) => {
      try {
        const { uid } = req.user;
        const { status } = req.query;

        let query = {
          assignedRiderId: uid
        };

        if (status && status !== 'all') {
          query.status = status;
        }

        const deliveries = await parcelsCollection.find(query)
          .sort({ createdAt: -1 })
          .toArray();

        res.json({
          success: true,
          count: deliveries.length,
          data: deliveries
        });
      } catch (error) {
        console.error("❌ Error fetching assigned deliveries:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // PATCH /rider/deliveries/:id/accept - Rider accepts delivery
    app.patch('/rider/deliveries/:id/accept', verifyFBToken, async (req, res) => {
      try {
        const { id } = req.params;
        const { uid } = req.user;

        const parcel = await parcelsCollection.findOne({
          _id: new ObjectId(id),
          assignedRiderId: uid,
          status: 'assigned'
        });

        if (!parcel) {
          return res.status(404).json({
            success: false,
            message: 'Parcel not found or not assigned to you'
          });
        }

        const result = await parcelsCollection.updateOne(
          { _id: new ObjectId(id) },
          {
            $set: {
              status: 'picked-up',
              pickedUpAt: new Date().toISOString(),
              updatedAt: new Date().toISOString()
            },
            $push: {
              statusHistory: {
                status: 'picked-up',
                timestamp: new Date().toISOString(),
                note: 'Parcel picked up by rider',
                updatedBy: uid
              }
            }
          }
        );

        if (result.modifiedCount === 1) {
          res.json({
            success: true,
            message: 'Delivery accepted successfully'
          });
        } else {
          res.status(400).json({
            success: false,
            message: 'Failed to accept delivery'
          });
        }
      } catch (error) {
        console.error("❌ Error accepting delivery:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // PATCH /rider/deliveries/:id/start - Rider starts delivery (in transit)
    app.patch('/rider/deliveries/:id/start', verifyFBToken, async (req, res) => {
      try {
        const { id } = req.params;
        const { uid } = req.user;

        const parcel = await parcelsCollection.findOne({
          _id: new ObjectId(id),
          assignedRiderId: uid,
          status: 'picked-up'
        });

        if (!parcel) {
          return res.status(404).json({
            success: false,
            message: 'Parcel not found or not in picked-up status'
          });
        }

        const result = await parcelsCollection.updateOne(
          { _id: new ObjectId(id) },
          {
            $set: {
              status: 'in-transit',
              inTransitAt: new Date().toISOString(),
              updatedAt: new Date().toISOString()
            },
            $push: {
              statusHistory: {
                status: 'in-transit',
                timestamp: new Date().toISOString(),
                note: 'Parcel in transit',
                updatedBy: uid
              }
            }
          }
        );

        if (result.modifiedCount === 1) {
          res.json({
            success: true,
            message: 'Delivery started successfully'
          });
        } else {
          res.status(400).json({
            success: false,
            message: 'Failed to start delivery'
          });
        }
      } catch (error) {
        console.error("❌ Error starting delivery:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // PATCH /rider/deliveries/:id/out-for-delivery - Rider marks as out for delivery
    app.patch('/rider/deliveries/:id/out-for-delivery', verifyFBToken, async (req, res) => {
      try {
        const { id } = req.params;
        const { uid } = req.user;

        const parcel = await parcelsCollection.findOne({
          _id: new ObjectId(id),
          assignedRiderId: uid,
          status: 'in-transit'
        });

        if (!parcel) {
          return res.status(404).json({
            success: false,
            message: 'Parcel not found or not in transit'
          });
        }

        const result = await parcelsCollection.updateOne(
          { _id: new ObjectId(id) },
          {
            $set: {
              status: 'out-for-delivery',
              outForDeliveryAt: new Date().toISOString(),
              updatedAt: new Date().toISOString()
            },
            $push: {
              statusHistory: {
                status: 'out-for-delivery',
                timestamp: new Date().toISOString(),
                note: 'Parcel out for delivery',
                updatedBy: uid
              }
            }
          }
        );

        if (result.modifiedCount === 1) {
          res.json({
            success: true,
            message: 'Parcel marked as out for delivery'
          });
        } else {
          res.status(400).json({
            success: false,
            message: 'Failed to update status'
          });
        }
      } catch (error) {
        console.error("❌ Error updating delivery status:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // PATCH /rider/deliveries/:id/complete - Rider completes delivery
    app.patch('/rider/deliveries/:id/complete', verifyFBToken, async (req, res) => {
      try {
        const { id } = req.params;
        const { uid } = req.user;
        const { deliveredTo, deliveryNotes, hasPhotoProof } = req.body;

        const parcel = await parcelsCollection.findOne({
          _id: new ObjectId(id),
          assignedRiderId: uid,
          status: 'out-for-delivery'
        });

        if (!parcel) {
          return res.status(404).json({
            success: false,
            message: 'Parcel not found or not out for delivery'
          });
        }

        const result = await parcelsCollection.updateOne(
          { _id: new ObjectId(id) },
          {
            $set: {
              status: 'delivered',
              deliveredAt: new Date().toISOString(),
              deliveredTo: deliveredTo,
              deliveryNotes: deliveryNotes,
              hasPhotoProof: hasPhotoProof,
              deliveryFee: 10,
              updatedAt: new Date().toISOString()
            },
            $push: {
              statusHistory: {
                status: 'delivered',
                timestamp: new Date().toISOString(),
                note: `Parcel delivered to ${deliveredTo}`,
                updatedBy: uid
              }
            }
          }
        );

        if (result.modifiedCount === 1) {
          res.json({
            success: true,
            message: 'Delivery completed successfully'
          });
        } else {
          res.status(400).json({
            success: false,
            message: 'Failed to complete delivery'
          });
        }
      } catch (error) {
        console.error("❌ Error completing delivery:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // ==================== RIDER EARNINGS ENDPOINTS ====================

    // GET /rider/earnings/summary - Get rider earnings summary
    app.get('/rider/earnings/summary', verifyFBToken, async (req, res) => {
      try {
        const { riderId } = req.query;

        if (!riderId) {
          return res.status(400).json({
            success: false,
            message: 'riderId is required'
          });
        }

        const deliveries = await parcelsCollection.find({
          assignedRiderId: riderId,
          status: 'delivered'
        }).toArray();

        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const todayDeliveries = deliveries.filter(d =>
          new Date(d.deliveredAt) >= today
        );

        const todayEarnings = todayDeliveries.reduce((sum, d) =>
          sum + (d.deliveryFee || 10), 0
        );

        const totalEarnings = deliveries.reduce((sum, d) =>
          sum + (d.deliveryFee || 10), 0
        );

        const pendingDeliveries = await parcelsCollection.find({
          assignedRiderId: riderId,
          status: { $in: ['assigned', 'picked-up', 'in-transit', 'out-for-delivery'] }
        }).toArray();

        const pendingEarnings = pendingDeliveries.reduce((sum, d) =>
          sum + (d.deliveryFee || 10), 0
        );

        const withdrawnAmount = 0;

        res.json({
          success: true,
          data: {
            today: todayEarnings,
            total: totalEarnings,
            pending: pendingEarnings,
            availableBalance: totalEarnings - withdrawnAmount,
            deliveryCount: deliveries.length,
            weeklyDeliveries: deliveries.filter(d => {
              const weekAgo = new Date();
              weekAgo.setDate(weekAgo.getDate() - 7);
              return new Date(d.deliveredAt) >= weekAgo;
            }).length
          }
        });
      } catch (error) {
        console.error('❌ Error fetching earnings summary:', error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // GET /rider/earnings - Get detailed earnings with period filter
    app.get('/rider/earnings', verifyFBToken, async (req, res) => {
      try {
        const { riderId, period } = req.query;

        if (!riderId) {
          return res.status(400).json({
            success: false,
            message: 'riderId is required'
          });
        }

        const now = new Date();
        let startDate;

        if (period === 'week') {
          startDate = new Date(now.setDate(now.getDate() - 7));
        } else if (period === 'month') {
          startDate = new Date(now.setMonth(now.getMonth() - 1));
        } else if (period === 'year') {
          startDate = new Date(now.setFullYear(now.getFullYear() - 1));
        } else {
          startDate = new Date(0);
        }

        const allDeliveries = await parcelsCollection.find({
          assignedRiderId: riderId,
          status: 'delivered'
        }).toArray();

        const periodDeliveries = allDeliveries.filter(d =>
          new Date(d.deliveredAt) >= startDate
        );

        const periodTotal = periodDeliveries.reduce((sum, d) =>
          sum + (d.deliveryFee || 10), 0
        );

        const total = allDeliveries.reduce((sum, d) =>
          sum + (d.deliveryFee || 10), 0
        );

        const pendingDeliveries = await parcelsCollection.find({
          assignedRiderId: riderId,
          status: { $in: ['assigned', 'picked-up', 'in-transit', 'out-for-delivery'] }
        }).toArray();

        const pending = pendingDeliveries.reduce((sum, d) =>
          sum + (d.deliveryFee || 10), 0
        );

        const withdrawn = 0;

        res.json({
          success: true,
          data: {
            total,
            periodTotal,
            pending,
            withdrawn,
            availableBalance: total - withdrawn,
            deliveryCount: periodDeliveries.length,
            averagePerDelivery: periodDeliveries.length ?
              (periodTotal / periodDeliveries.length).toFixed(2) : 0,
            weeklyDeliveries: allDeliveries.filter(d => {
              const weekAgo = new Date();
              weekAgo.setDate(weekAgo.getDate() - 7);
              return new Date(d.deliveredAt) >= weekAgo;
            }).length
          }
        });
      } catch (error) {
        console.error('❌ Error fetching earnings:', error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // GET /rider/transactions - Get rider transaction history
    app.get('/rider/transactions', verifyFBToken, async (req, res) => {
      try {
        const { riderId } = req.query;

        if (!riderId) {
          return res.status(400).json({
            success: false,
            message: 'riderId is required'
          });
        }

        const deliveries = await parcelsCollection.find({
          assignedRiderId: riderId,
          status: 'delivered'
        }).sort({ deliveredAt: -1 }).toArray();

        const earningTransactions = deliveries.map(d => ({
          _id: d._id,
          type: 'earning',
          description: `Delivery - ${d.parcelName}`,
          amount: d.deliveryFee || 10,
          status: 'completed',
          createdAt: d.deliveredAt,
          reference: d.trackingId
        }));

        res.json({
          success: true,
          data: earningTransactions
        });
      } catch (error) {
        console.error('❌ Error fetching transactions:', error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // POST /rider/cashout - Request cashout
    app.post('/rider/cashout', verifyFBToken, async (req, res) => {
      try {
        const { riderId, amount, method, account } = req.body;

        if (!riderId || !amount || !method || !account) {
          return res.status(400).json({
            success: false,
            message: 'Missing required fields'
          });
        }

        const deliveries = await parcelsCollection.find({
          assignedRiderId: riderId,
          status: 'delivered'
        }).toArray();

        const totalEarnings = deliveries.reduce((sum, d) =>
          sum + (d.deliveryFee || 10), 0
        );

        if (amount > totalEarnings) {
          return res.status(400).json({
            success: false,
            message: 'Insufficient balance'
          });
        }

        res.json({
          success: true,
          message: 'Cashout request submitted successfully',
          data: {
            requestId: new ObjectId().toString(),
            amount,
            method,
            account,
            status: 'pending',
            createdAt: new Date().toISOString()
          }
        });
      } catch (error) {
        console.error('❌ Error processing cashout:', error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // =============== ADMIN USER MANAGEMENT ==================

    // GET /users/profile - Get current user's profile
    app.get('/users/profile', verifyFBToken, async (req, res) => {
      try {
        const { email } = req.user;
        const user = await usersCollection.findOne({ email });

        if (!user) {
          return res.status(404).json({
            success: false,
            message: 'User not found'
          });
        }

        res.json({
          success: true,
          data: user
        });
      } catch (error) {
        console.error("❌ Error fetching user profile:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // Get user role
    app.get('/users/role', verifyFBToken, async (req, res) => {
      try {
        const { email } = req.query;
        const user = await usersCollection.findOne({ email });
        res.json({ role: user?.role || 'user' });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get all users (admin only)
    app.get('/users', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { search } = req.query;

        let query = {};
        if (search) {
          query = {
            $or: [
              { name: { $regex: search, $options: 'i' } },
              { email: { $regex: search, $options: 'i' } }
            ]
          };
        }

        const users = await usersCollection.find(query).toArray();
        res.json({ data: users });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Make user admin
    app.patch('/users/make-admin/:id', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { id } = req.params;

        const result = await usersCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: { role: 'admin' } }
        );

        if (result.modifiedCount === 1) {
          res.json({ success: true, message: 'User promoted to admin' });
        } else {
          res.status(400).json({ success: false, message: 'Failed to update user' });
        }
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get admin stats
    app.get('/admin/stats', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const [totalUsers, totalRiders, totalParcels, pendingRiders, activeRiders, inactiveRiders, rejectedRiders] = await Promise.all([
          usersCollection.countDocuments(),
          ridersCollection.countDocuments(),
          parcelsCollection.countDocuments(),
          ridersCollection.countDocuments({ status: 'pending' }),
          ridersCollection.countDocuments({ status: 'active' }),
          ridersCollection.countDocuments({ status: 'inactive' }),
          ridersCollection.countDocuments({ status: 'rejected' })
        ]);

        const paymentHistory = await paymentHistoryCollection.find({}).toArray();
        const totalRevenue = paymentHistory.reduce((sum, payment) => sum + (payment.amount || 0), 0);

        const today = new Date().toISOString().split('T')[0];
        const todayParcels = await parcelsCollection.countDocuments({
          createdAt: { $regex: today }
        });

        res.json({
          success: true,
          data: {
            totalUsers,
            totalRiders,
            totalParcels,
            totalRevenue,
            pendingRiders,
            activeRiders,
            inactiveRiders,
            rejectedRiders,
            todayParcels
          }
        });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // =============== DEBUG ENDPOINT FOR RIDER LOOKUP ==================
    app.get('/debug/rider/:id', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { id } = req.params;

        let rider = null;
        try {
          rider = await ridersCollection.findOne({ _id: new ObjectId(id) });
        } catch (e) {
          console.log('Not a valid ObjectId');
        }

        if (!rider) {
          rider = await ridersCollection.findOne({ userId: id });
        }

        if (!rider) {
          const allRiders = await ridersCollection.find({}).toArray();
          rider = allRiders.find(r =>
            r._id.toString() === id ||
            r.userId === id ||
            r.userId?.toString() === id
          );
        }

        const allRiders = await ridersCollection.find({}).toArray();
        const riderIds = allRiders.map(r => ({
          _id: r._id.toString(),
          userId: r.userId,
          name: r.name,
          email: r.email,
          status: r.status
        }));

        res.json({
          success: true,
          searchId: id,
          riderFound: rider ? true : false,
          rider: rider,
          allRiderIds: riderIds
        });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Start server
    app.listen(port, () => {
      console.log(`=================================`);
      console.log(`🚀 Server is running on port: ${port}`);
      console.log(`📁 MongoDB: Connected`);
      console.log(`📊 Collections: parcels, users, riders, payment_history`);
      console.log(`🔗 Local: http://localhost:${port}`);
      console.log(`=================================`);
    });

  } catch (error) {
    console.error("❌ MongoDB connection error:", error);
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGINT', async () => {
  console.log('🛑 Shutting down gracefully...');
  await client.close();
  console.log('📦 MongoDB connection closed.');
  process.exit(0);
});

run().catch(console.error);