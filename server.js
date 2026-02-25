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

const serviceAccount = require("./firebase-adminsdk.json");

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
    ridersCollection.createIndex({ userId: 1 }, { unique: true });
    ridersCollection.createIndex({ status: 1 });
    ridersCollection.createIndex({ drivingLicense: 1 }, { unique: true });
    ridersCollection.createIndex({ nid: 1 }, { unique: true });
    ridersCollection.createIndex({ bikeRegistration: 1 }, { unique: true });
    ridersCollection.createIndex({ region: 1 });
    ridersCollection.createIndex({ appliedAt: -1 });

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

      //verify token\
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

    app.post('/users', async (req, res) => {
      try {
        const userData = req.body;
        const { email } = userData;

        console.log("📝 Creating user with data:", userData);

        // Check if user already exists
        const userExists = await usersCollection.findOne({ email });

        if (userExists) {
          return res.status(400).json({
            success: false,
            message: 'User already exists'
          });
        }

        // Add timestamps
        const finalUserData = {
          ...userData,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };

        // Insert user into database
        const result = await usersCollection.insertOne(finalUserData);

        // Get the inserted user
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

        // Remove fields that shouldn't be updated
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
          // Fetch the updated user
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
          status: 'pending'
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
        const { email } = req.body; // Remove status from body

        const parcel = await parcelsCollection.findOne({
          _id: new ObjectId(id)
        });

        if (!parcel) {
          return res.status(404).json({
            success: false,
            message: 'Parcel not found'
          });
        }

        // DEBUG: Log what's in the parcel and what email we're checking
        console.log('🔍 [DEBUG] Cancel check:', {
          parcelId: id,
          userEmail: parcel.userEmail,
          senderEmail: parcel.senderEmail,
          requestEmail: email,
          status: parcel.status,
          paymentStatus: parcel.paymentStatus
        });

        // FIXED: Accept ANY of these email fields
        const allowedEmails = [
          parcel.userEmail,
          parcel.senderEmail,
          parcel.receiverEmail // Also check receiver email
        ].filter(e => e && e !== 'anonymous' && e !== 'anonymous@example.com'); // Filter out placeholder emails

        console.log('📧 [DEBUG] Allowed emails:', allowedEmails);

        if (!allowedEmails.includes(email)) {
          console.log('❌ [DEBUG] Email not authorized:', email);
          return res.status(403).json({
            success: false,
            message: `Unauthorized to cancel this parcel. Your email: ${email}, Parcel emails: ${allowedEmails.join(', ')}`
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
          cancelledAt: new Date().toISOString() // Always use server time
        };

        const result = await parcelsCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: updateData }
        );

        if (result.modifiedCount === 1) {
          const updatedParcel = await parcelsCollection.findOne({ _id: new ObjectId(id) });

          console.log('✅ [DEBUG] Parcel cancelled:', {
            parcelId: id,
            trackingId: updatedParcel.trackingId,
            status: updatedParcel.status
          });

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

        // DEBUG: Log what's in the parcel and what email we're checking
        console.log('🔍 [DEBUG] Delete check:', {
          parcelId: id,
          userEmail: parcel.userEmail,
          senderEmail: parcel.senderEmail,
          requestEmail: email,
          status: parcel.status,
          trackingId: parcel.trackingId
        });

        // FIXED: Accept ANY of these email fields
        const allowedEmails = [
          parcel.userEmail,
          parcel.senderEmail,
          parcel.receiverEmail
        ].filter(e => e && e !== 'anonymous' && e !== 'anonymous@example.com');

        console.log('📧 [DEBUG] Allowed emails for delete:', allowedEmails);

        if (!allowedEmails.includes(email)) {
          console.log('❌ [DEBUG] Email not authorized for delete:', email);
          return res.status(403).json({
            success: false,
            message: `Unauthorized to delete this parcel. Your email: ${email}, Parcel emails: ${allowedEmails.join(', ')}`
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
          console.log('🗑️ [DEBUG] Parcel deleted:', {
            parcelId: id,
            trackingId: parcel.trackingId
          });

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

    // PATCH /parcels/:id/status - Update parcel status (admin use)
    app.patch('/parcels/:id/status', async (req, res) => {
      try {
        const { id } = req.params;
        const { status } = req.body;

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
          status: status,
          updatedAt: new Date().toISOString()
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

    // Add this route to your server.js after the GET /parcels route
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

        console.log('💰 Creating payment intent:', {
          amountInCents,
          parcelId,
          userEmail
        });

        // Validate required fields
        if (!amountInCents || !parcelId || !userEmail) {
          return res.status(400).json({
            success: false,
            error: 'Missing required fields: amountInCents, parcelId, userEmail'
          });
        }

        // Get parcel details for metadata
        const parcel = await parcelsCollection.findOne({
          _id: new ObjectId(parcelId)
        });

        if (!parcel) {
          return res.status(404).json({
            success: false,
            error: 'Parcel not found'
          });
        }

        // Create payment intent with metadata
        const paymentIntent = await stripe.paymentIntents.create({
          amount: amountInCents,
          currency: "usd",
          payment_method_types: ["card"], // Fixed typo
          metadata: {
            parcelId: parcelId,
            trackingId: parcel.trackingId,
            userEmail: userEmail,
            parcelName: parcel.parcelName
          }
        });

        console.log('✅ Payment Intent created:', paymentIntent.id);
        console.log('🔑 Client Secret:', paymentIntent.client_secret);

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

        // Get all payment history for this user, latest first
        const payments = await paymentHistoryCollection.find({
          userEmail: email
        })
          .sort({ transactionDate: -1 }) // -1 = descending (newest first)
          .toArray();

        // For each payment, get parcel details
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

    // GET /payment-history/:paymentId - Get single payment record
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

        console.log('✅ Confirm payment request:', {
          paymentIntentId,
          parcelId,
          userEmail
        });

        // 1. Verify payment with Stripe
        const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);

        if (paymentIntent.status !== 'succeeded') {
          return res.status(400).json({
            success: false,
            message: `Payment not succeeded. Status: ${paymentIntent.status}`
          });
        }

        // 2. Get parcel details
        const parcel = await parcelsCollection.findOne({
          _id: new ObjectId(parcelId)
        });

        if (!parcel) {
          return res.status(404).json({
            success: false,
            message: 'Parcel not found'
          });
        }

        // 3. Update parcel payment status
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

        // 4. Create payment history record
        const paymentHistoryData = {
          paymentIntentId: paymentIntentId,
          parcelId: parcelId,
          userEmail: userEmail,
          trackingId: parcel.trackingId,
          amount: paymentIntent.amount / 100, // Convert cents to dollars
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

        console.log('✅ Payment confirmed and records updated:', {
          parcelUpdated: updateResult.modifiedCount,
          historyId: historyResult.insertedId
        });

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




    // ==================== RIDER MANAGEMENT ENDPOINTS ====================

    // POST /riders - Apply to become a rider
    app.post('/riders', verifyFBToken, async (req, res) => {
      try {
        const riderData = req.body;
        const { uid, email, name } = req.user; // From Firebase token

        console.log("📝 Creating rider application for:", { uid, email, name });

        // Check if user already has a rider application
        const existingRider = await ridersCollection.findOne({ userId: uid });

        if (existingRider) {
          return res.status(400).json({
            success: false,
            message: 'You have already submitted a rider application'
          });
        }

        // Check for duplicate documents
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

        // Create rider application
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
          adminNotes: ''
        };

        const result = await ridersCollection.insertOne(finalRiderData);

        // Get the inserted rider
        const insertedRider = {
          _id: result.insertedId,
          ...finalRiderData
        };

        console.log("✅ Rider application created:", insertedRider._id);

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

    // GET /riders - Get riders with optional status filter
    app.get('/riders', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { status } = req.query;
        const { uid, email } = req.user;

        console.log("📋 Fetching riders for:", { uid, email });

        // Build query
        let query = {};

        // Filter by status if provided
        if (status) {
          query.status = status;
        }

        // If user wants to see their own application
        if (status === 'my-application') {
          query.userId = uid;
          delete query.status;
        }

        const riders = await ridersCollection.find(query)
          .sort({ appliedAt: -1 })
          .toArray();

        console.log(`✅ Found ${riders.length} riders`);

        res.json({
          success: true,
          count: riders.length,
          data: riders
        });

      } catch (error) {
        console.error("❌ Error fetching riders:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // GET /riders/:id - Get single rider
    app.get('/riders/:id', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { id } = req.params;
        const { uid, email } = req.user;

        console.log("🔍 Fetching rider:", { riderId: id, user: email });

        const rider = await ridersCollection.findOne({
          _id: new ObjectId(id)
        });

        if (!rider) {
          return res.status(404).json({
            success: false,
            message: 'Rider not found'
          });
        }

        console.log("✅ Rider found:", rider._id);

        res.json({
          success: true,
          data: rider
        });

      } catch (error) {
        console.error("❌ Error fetching rider:", error);
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // PATCH /riders/:id - Update rider status
    app.patch('/riders/:id', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { id } = req.params;
        const { status, adminNotes } = req.body;
        const { uid, email } = req.user;

        console.log("🔄 Updating rider status:", { riderId: id, status, user: email });

        // Check if rider exists
        const rider = await ridersCollection.findOne({
          _id: new ObjectId(id)
        });

        if (!rider) {
          return res.status(404).json({
            success: false,
            message: 'Rider not found'
          });
        }

        // Validate status
        const validStatuses = ['pending', 'active', 'inactive', 'rejected'];
        if (status && !validStatuses.includes(status)) {
          return res.status(400).json({
            success: false,
            message: `Invalid status. Must be one of: ${validStatuses.join(', ')}`
          });
        }

        // Prepare update data
        const updateData = {
          updatedAt: new Date().toISOString()
        };

        if (status) {
          updateData.status = status;

          // Set timestamps based on status change
          if (status === 'active') {
            updateData.activatedAt = new Date().toISOString();
            updateData.reviewedAt = new Date().toISOString();
          } else if (status === 'rejected') {
            updateData.reviewedAt = new Date().toISOString();
          }
        }

        if (adminNotes !== undefined) {
          updateData.adminNotes = adminNotes;
        }

        // Update rider
        const result = await ridersCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: updateData }
        );

        if (result.modifiedCount === 1) {
          const updatedRider = await ridersCollection.findOne({ _id: new ObjectId(id) });

          console.log("✅ Rider updated:", {
            riderId: id,
            newStatus: status || 'no change',
            modifiedCount: result.modifiedCount
          });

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

    // DELETE /riders/:id - Delete rider
    app.delete('/riders/:id', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { id } = req.params;
        const { uid, email } = req.user;

        console.log("🗑️ Deleting rider:", { riderId: id, user: email });

        // Check if rider exists
        const rider = await ridersCollection.findOne({
          _id: new ObjectId(id)
        });

        if (!rider) {
          return res.status(404).json({
            success: false,
            message: 'Rider not found'
          });
        }

        // Delete rider
        const result = await ridersCollection.deleteOne({
          _id: new ObjectId(id)
        });

        if (result.deletedCount === 1) {
          console.log("✅ Rider deleted:", {
            riderId: id,
            name: rider.name,
            email: rider.email
          });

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

    // GET /riders/stats - Get rider statistics
    app.get('/riders/stats', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { uid } = req.user;

        console.log("📊 Getting rider stats for user:", uid);

        // Get counts by status
        const [total, pending, active, inactive, rejected] = await Promise.all([
          ridersCollection.countDocuments({}),
          ridersCollection.countDocuments({ status: 'pending' }),
          ridersCollection.countDocuments({ status: 'active' }),
          ridersCollection.countDocuments({ status: 'inactive' }),
          ridersCollection.countDocuments({ status: 'rejected' })
        ]);

        // Get recent applications (last 7 days)
        const oneWeekAgo = new Date();
        oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);

        const recentApplications = await ridersCollection.countDocuments({
          appliedAt: { $gte: oneWeekAgo.toISOString() }
        });

        // Get applications by region
        const regionStats = await ridersCollection.aggregate([
          { $group: { _id: "$region", count: { $sum: 1 } } },
          { $sort: { count: -1 } }
        ]).toArray();

        console.log("✅ Rider stats calculated:", { total, pending, active });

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

    // PATCH /riders/:id/verify-documents - Verify rider documents
    app.patch('/riders/:id/verify-documents', verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { id } = req.params;
        const { documentsVerified, backgroundCheck } = req.body;
        const { uid } = req.user;

        console.log("📄 Verifying rider documents:", { riderId: id, documentsVerified, backgroundCheck });

        // Check if rider exists
        const rider = await ridersCollection.findOne({
          _id: new ObjectId(id)
        });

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

        // Update rider
        const result = await ridersCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: updateData }
        );

        if (result.modifiedCount === 1) {
          const updatedRider = await ridersCollection.findOne({ _id: new ObjectId(id) });

          console.log("✅ Rider documents updated:", {
            riderId: id,
            documentsVerified: updatedRider.documentsVerified,
            backgroundCheck: updatedRider.backgroundCheck
          });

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


    // ===============ADMIN PANEL CODE==================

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
    // Get all users (admin only) - Updated to search both name and email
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

        // Calculate total revenue from payment history
        const paymentHistory = await paymentHistoryCollection.find({}).toArray();
        const totalRevenue = paymentHistory.reduce((sum, payment) => sum + (payment.amount || 0), 0);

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
            rejectedRiders
          }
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