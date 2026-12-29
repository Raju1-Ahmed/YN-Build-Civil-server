import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import multer from 'multer';
import { createPropertyDevelopmentRoutes, propertyDevelopmentUploadErrorHandler } from './routes/propertyDevelopmentEnquiry.js';
import { getEnv } from './config/env.js';

const app = express();
const nodeEnvironment = getEnv('NODE_ENV', 'development');
const port = Number(getEnv('PORT', 5000));
const adminEmail = getEnv('ADMIN_EMAIL');
const adminPassword = getEnv('ADMIN_PASSWORD');
const normaliseFrontendOrigin = (origin) => origin
  .trim()
  .replace(/^https\\:\/\//, 'https://')
  .replace(/\/+$/, '');
const configuredFrontendOrigins = (getEnv('FRONTEND_ORIGINS', '') || '')
  .split(',')
  .map(normaliseFrontendOrigin)
  .filter(Boolean);
const frontendOrigins = [...new Set([
  ...configuredFrontendOrigins,
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'https://yn-property-development.netlify.app',
  'https://ynbuildingandcivil.com.au',
  'https://www.ynbuildingandcivil.com.au',
])];

if (!getEnv('MONGODB_URI') || !adminEmail || !adminPassword || !getEnv('SESSION_SECRET')) {
  throw new Error('Missing MONGODB_URI, YNDEV_ADMIN_EMAIL, YNDEV_ADMIN_PASSWORD or SESSION_SECRET in Server/.env');
}

app.use(cors({ origin: frontendOrigins, credentials: true }));
app.use(cookieParser());
app.use(express.json({ limit: '1mb' }));

const enquirySchema = new mongoose.Schema({
  fullName: { type: String, required: true, trim: true },
  phone: { type: String, required: true, trim: true },
  email: { type: String, required: true, trim: true, lowercase: true },
  location: { type: String, required: true, trim: true },
  requiredService: { type: String, required: true, trim: true },
  projectType: { type: String, required: true, trim: true },
  projectDescription: { type: String, required: true, trim: true },
  startDate: { type: String, required: true, trim: true },
  privacyConsent: { type: Boolean, required: true },
  status: { type: String, enum: ['New', 'In Progress', 'Contacted', 'Closed'], default: 'New' },
  files: [{
    fileId: mongoose.Schema.Types.ObjectId,
    filename: String,
    contentType: String,
    size: Number,
  }],
}, { timestamps: true });

const Enquiry = mongoose.model('Enquiry', enquirySchema);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 5, fileSize: 10 * 1024 * 1024 },
  fileFilter: (_request, file, callback) => {
    const allowed = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
    callback(null, allowed.includes(file.mimetype));
  },
});

let gridBucket;
let propertyDevelopmentGridBucket;
const connectDatabase = async () => {
  if (mongoose.connection.readyState === 1) return;
  await mongoose.connect(getEnv('MONGODB_URI'));
  gridBucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'projectFiles' });
  propertyDevelopmentGridBucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'propertyDevelopmentFiles' });
};

const getPropertyDevelopmentGridBucket = () => propertyDevelopmentGridBucket;

const createSessionToken = (email) => jwt.sign({ email, role: 'admin' }, getEnv('SESSION_SECRET'), { expiresIn: '8h' });

const requireAdmin = (request, response, next) => {
  try {
    const token = request.cookies.yn_admin_session;
    if (!token) return response.status(401).json({ error: 'Admin authentication required.' });
    request.admin = jwt.verify(token, getEnv('SESSION_SECRET'));
    return next();
  } catch {
    return response.status(401).json({ error: 'Your admin session has expired.' });
  }
};

app.get('/health', (_request, response) => response.json({ ok: true, service: 'yn-build-civil-server' }));

app.post('/api/admin/login', (request, response) => {
  const { email, password } = request.body || {};
  if (email !== adminEmail || password !== adminPassword) {
    return response.status(401).json({ error: 'Invalid admin email or password.' });
  }

  response.cookie('yn_admin_session', createSessionToken(email), {
    httpOnly: true,
    sameSite: nodeEnvironment === 'production' ? 'none' : getEnv('COOKIE_SAMESITE', 'lax'),
    secure: nodeEnvironment === 'production',
    maxAge: 8 * 60 * 60 * 1000,
  });
  return response.json({ ok: true });
});

app.post('/api/admin/logout', (_request, response) => {
  response.clearCookie('yn_admin_session');
  response.json({ ok: true });
});

app.get('/api/admin/session', requireAdmin, (_request, response) => response.json({ ok: true }));

app.post('/api/submit-enquiry', upload.array('projectFiles', 5), async (request, response, next) => {
  try {
    await connectDatabase();
    const required = ['fullName', 'phone', 'email', 'location', 'requiredService', 'projectType', 'projectDescription', 'startDate'];
    const missing = required.filter((field) => !String(request.body[field] || '').trim());
    if (missing.length || request.body.privacyConsent !== 'on') {
      return response.status(400).json({ error: 'Please complete all required fields and accept the privacy policy.' });
    }

    const files = [];
    for (const file of request.files || []) {
      const fileId = new mongoose.Types.ObjectId();
      await new Promise((resolve, reject) => {
        const stream = gridBucket.openUploadStreamWithId(fileId, file.originalname, {
          contentType: file.mimetype,
          metadata: { enquiryEmail: request.body.email },
        });
        stream.on('finish', resolve);
        stream.on('error', reject);
        stream.end(file.buffer);
      });
      files.push({ fileId, filename: file.originalname, contentType: file.mimetype, size: file.size });
    }

    const enquiry = await Enquiry.create({
      fullName: request.body.fullName,
      phone: request.body.phone,
      email: request.body.email,
      location: request.body.location,
      requiredService: request.body.requiredService,
      projectType: request.body.projectType,
      projectDescription: request.body.projectDescription,
      startDate: request.body.startDate,
      privacyConsent: true,
      files,
    });

    return response.status(201).json({ ok: true, enquiryId: enquiry._id });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/admin/enquiries', requireAdmin, async (_request, response, next) => {
  try {
    await connectDatabase();
    const enquiries = await Enquiry.find().sort({ createdAt: -1 }).lean();
    return response.json({ ok: true, enquiries: enquiries.map((enquiry) => ({
      ...enquiry,
      files: enquiry.files.map((file) => ({
        ...file,
        fileId: String(file.fileId),
        downloadUrl: `/api/admin/files/${file.fileId}`,
      })),
    })) });
  } catch (error) {
    return next(error);
  }
});

app.patch('/api/admin/enquiries/:id/status', requireAdmin, async (request, response, next) => {
  try {
    await connectDatabase();
    const statuses = ['New', 'In Progress', 'Contacted', 'Closed'];
    if (!statuses.includes(request.body?.status)) return response.status(400).json({ error: 'Invalid enquiry status.' });
    const enquiry = await Enquiry.findByIdAndUpdate(request.params.id, { status: request.body.status }, { new: true }).lean();
    if (!enquiry) return response.status(404).json({ error: 'Enquiry not found.' });
    return response.json({ ok: true, status: enquiry.status });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/admin/files/:id', requireAdmin, async (request, response, next) => {
  try {
    await connectDatabase();
    const fileId = new mongoose.Types.ObjectId(request.params.id);
    const [file] = await mongoose.connection.db.collection('projectFiles.files').find({ _id: fileId }).limit(1).toArray();
    if (!file) return response.status(404).json({ error: 'File not found.' });
    response.setHeader('Content-Type', file.contentType || 'application/octet-stream');
    response.setHeader('Content-Disposition', `attachment; filename="${file.filename.replace(/"/g, '')}"`);
    gridBucket.openDownloadStream(fileId).pipe(response);
    return undefined;
  } catch (error) {
    return next(error);
  }
});

app.use('/api/property-development', createPropertyDevelopmentRoutes({
  connectDatabase,
  getGridBucket: getPropertyDevelopmentGridBucket,
  requireAdmin,
}));
app.use(propertyDevelopmentUploadErrorHandler);

app.use((error, _request, response, _next) => {
  console.error(error);
  if (error instanceof multer.MulterError || error.message?.includes('File too large')) {
    return response.status(400).json({ error: 'Each upload must be a supported PDF/image up to 10 MB.' });
  }
  return response.status(500).json({ error: 'Server error. Please try again later.' });
});

connectDatabase()
  .then(() => app.listen(port, () => console.log(`YN Build & Civil server running on http://localhost:${port}`)))
  .catch((error) => {
    console.error('MongoDB connection failed:', error.message);
    process.exit(1);
  });
