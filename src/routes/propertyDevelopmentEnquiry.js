import { Router } from 'express';
import multer from 'multer';
import mongoose from 'mongoose';
import { PropertyDevelopmentEnquiry } from '../models/propertyDevelopmentEnquiry.js';
import { getEnv } from '../config/env.js';

const allowedExtensions = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.doc', '.docx', '.xls', '.xlsx', '.dwg', '.dxf']);
const allowedMimeTypes = new Set([
  'application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/acad', 'application/dxf', 'image/vnd.dwg', 'application/octet-stream',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 10, fileSize: 20 * 1024 * 1024 },
  fileFilter: (_request, file, callback) => {
    const extension = file.originalname.toLowerCase().slice(file.originalname.lastIndexOf('.'));
    callback(null, allowedExtensions.has(extension) && allowedMimeTypes.has(file.mimetype));
  },
});

const createReference = () => {
  const date = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  return `YN-${date}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
};

const isEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

const sendAdminEmail = async (enquiry) => {
  if (!getEnv('BREVO_API_KEY') || !getEnv('BREVO_SENDER_EMAIL') || !getEnv('ADMIN_NOTIFICATION_EMAIL')) {
    console.warn('Brevo notification skipped: configure BREVO_API_KEY, BREVO_SENDER_EMAIL and ADMIN_NOTIFICATION_EMAIL.');
    return;
  }
  const serviceText = enquiry.services.map((service) => `${service.name}: ${(service.selections || []).join(', ') || 'Selected'}${service.otherDescription ? `; Other: ${service.otherDescription}` : ''}`).join('\n');
  const body = [
    `Enquiry reference: ${enquiry.enquiryReference}`,
    `Submitted: ${enquiry.createdAt.toISOString()}`,
    '',
    `Name: ${enquiry.customer.fullName}`,
    `Email: ${enquiry.customer.email}`,
    `Phone: ${enquiry.customer.phone}`,
    `Company: ${enquiry.customer.companyName || 'Not provided'}`,
    '',
    'Services:', serviceText,
    '',
    `Suburb: ${enquiry.project.suburb}`,
    `Postcode: ${enquiry.project.postcode}`,
    `Address: ${enquiry.project.fullAddress || 'Not provided'}`,
    `Budget: ${enquiry.project.budget || 'Not provided'}`,
    `Expected sale value: ${enquiry.project.expectedSaleValue || 'Not provided'}`,
    `Timeline: ${enquiry.project.timeline || 'Not provided'}`,
    `Additional information: ${enquiry.project.additionalInformation || 'Not provided'}`,
    `Files: ${enquiry.files.length}`,
  ].join('\n');

  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { accept: 'application/json', 'api-key': getEnv('BREVO_API_KEY'), 'content-type': 'application/json' },
    body: JSON.stringify({
      sender: { email: getEnv('BREVO_SENDER_EMAIL'), name: getEnv('BREVO_SENDER_NAME', 'YN Property Development') },
      to: [{ email: getEnv('ADMIN_NOTIFICATION_EMAIL') }],
      subject: `New property development enquiry ${enquiry.enquiryReference}`,
      textContent: body,
    }),
  });
  if (!response.ok) throw new Error(`Brevo notification failed with status ${response.status}.`);
};

export const createPropertyDevelopmentRoutes = ({ connectDatabase, getGridBucket, requireAdmin }) => {
  const router = Router();

  router.post('/enquiries', upload.array('projectFiles', 10), async (request, response, next) => {
    try {
      const payload = JSON.parse(request.body.payload || '{}');
      const { customer, services, project, privacyConsent } = payload;
      if (!customer?.fullName || !customer?.email || !isEmail(customer.email) || !customer?.phone) return response.status(400).json({ error: 'Valid customer details are required.' });
      if (!Array.isArray(services) || services.length === 0) return response.status(400).json({ error: 'Select at least one service.' });
      if (!project?.suburb || !project?.postcode) return response.status(400).json({ error: 'Project suburb and postcode are required.' });
      if (privacyConsent !== true) return response.status(400).json({ error: 'Privacy consent is required.' });

      await connectDatabase();
      const gridBucket = getGridBucket();
      const files = [];
      for (const file of request.files || []) {
        const fileId = new mongoose.Types.ObjectId();
        await new Promise((resolve, reject) => {
          const stream = gridBucket.openUploadStreamWithId(fileId, file.originalname, { contentType: file.mimetype, metadata: { enquiryEmail: customer.email } });
          stream.on('finish', resolve); stream.on('error', reject); stream.end(file.buffer);
        });
        files.push({ fileId, filename: file.originalname, contentType: file.mimetype, size: file.size });
      }
      const enquiry = await PropertyDevelopmentEnquiry.create({ enquiryReference: createReference(), customer, services, project, privacyConsent: true, files });
      try { await sendAdminEmail(enquiry); } catch (emailError) { console.error(emailError.message); }
      return response.status(201).json({ ok: true, enquiryReference: enquiry.enquiryReference });
    } catch (error) { return next(error); }
  });

  router.get('/enquiries', requireAdmin, async (_request, response, next) => {
    try { await connectDatabase(); return response.json({ ok: true, enquiries: await PropertyDevelopmentEnquiry.find().sort({ createdAt: -1 }).lean() }); } catch (error) { return next(error); }
  });

  router.get('/enquiries/:id', requireAdmin, async (request, response, next) => {
    try { await connectDatabase(); const enquiry = await PropertyDevelopmentEnquiry.findById(request.params.id).lean(); if (!enquiry) return response.status(404).json({ error: 'Enquiry not found.' }); return response.json({ ok: true, enquiry }); } catch (error) { return next(error); }
  });

  router.patch('/enquiries/:id/status', requireAdmin, async (request, response, next) => {
    try { await connectDatabase(); const statuses = ['New', 'In Progress', 'Contacted', 'Closed']; if (!statuses.includes(request.body?.status)) return response.status(400).json({ error: 'Invalid status.' }); const enquiry = await PropertyDevelopmentEnquiry.findByIdAndUpdate(request.params.id, { status: request.body.status }, { new: true }).lean(); if (!enquiry) return response.status(404).json({ error: 'Enquiry not found.' }); return response.json({ ok: true, status: enquiry.status }); } catch (error) { return next(error); }
  });

  router.get('/enquiries/:id/files/:fileId', requireAdmin, async (request, response, next) => {
    try { await connectDatabase(); const fileId = new mongoose.Types.ObjectId(request.params.fileId); const [file] = await mongoose.connection.db.collection('propertyDevelopmentFiles.files').find({ _id: fileId }).limit(1).toArray(); if (!file) return response.status(404).json({ error: 'File not found.' }); response.setHeader('Content-Type', file.contentType || 'application/octet-stream'); response.setHeader('Content-Disposition', `attachment; filename="${file.filename.replace(/"/g, '')}"`); getGridBucket().openDownloadStream(fileId).pipe(response); return undefined; } catch (error) { return next(error); }
  });

  return router;
};

export const propertyDevelopmentUploadErrorHandler = (error, _request, response, next) => {
  if (error instanceof multer.MulterError || error.message?.includes('File too large')) return response.status(400).json({ error: 'Upload up to 10 supported files, maximum 20 MB each.' });
  return next(error);
};
