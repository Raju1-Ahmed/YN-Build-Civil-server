import { Router } from 'express';
import multer from 'multer';
import mongoose from 'mongoose';
import { PropertyDevelopmentEnquiry } from '../models/propertyDevelopmentEnquiry.js';
import { getEnv } from '../config/env.js';

const allowedExtensions = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.doc', '.docx']);
const allowedMimeTypes = new Set([
  'application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 10, fileSize: 20 * 1024 * 1024 },
  fileFilter: (_request, file, callback) => {
    const extension = file.originalname.toLowerCase().slice(file.originalname.lastIndexOf('.'));
    if (!allowedExtensions.has(extension) || !allowedMimeTypes.has(file.mimetype)) return callback(new Error('Unsupported file type.'));
    return callback(null, true);
  },
});

const createReference = () => {
  const date = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  return `YN-${date}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
};

const isEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const allowedServiceOptions = {
  Design: new Set(['New Residential Home Design', 'Duplex / Dual Occupancy Design', 'Multi-Dwelling Development Design', 'Subdivision / Land Development Design', 'Site Planning & Layout', 'Architectural Plans', 'Other']),
  Demolition: new Set(['Residential House Demolition', 'Commercial Building Demolition', 'Partial Demolition', 'Garage / Shed Removal', 'Concrete Slab / Footing Removal', 'Site Clearing', 'Other']),
  'Civil Works': new Set(['Subdivision & Land Development', 'Site Preparation & Earthworks', 'Land Clearing & Excavation', 'Cut & Fill', 'Retaining Walls', 'Stormwater Drainage', 'Driveways & Access Works', 'Water & Sewer Connections', 'Other']),
  Construction: new Set(['New Residential Home Construction', 'Duplex / Dual Occupancy Construction', 'Multi-Residential Construction', 'Commercial Construction', 'Complete Construction', 'Construction Project Management', 'Construction Completion', 'Other']),
  'Property Sales': new Set(['Residential Property Sales', 'New Development Sales', 'Off-the-Plan Marketing', 'Development / Land Sales', 'Subdivision Lot Sales', 'Property Marketing & Promotion', 'Other']),
};
const allowedTimelines = new Set(['', 'As soon as possible', 'Within 1 month', 'Within 1–3 months', 'Within 3–6 months', 'Within 6–12 months', 'More than 12 months', 'Just planning / Getting quotes', 'Not sure yet']);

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
    '',
    'Services:', serviceText,
    '',
    `Project location: ${enquiry.project.location}`,
    `Timeline: ${enquiry.project.timeline || 'Not provided'}`,
    `Additional information: ${enquiry.project.additionalInformation || 'Not provided'}`,
    `Files: ${enquiry.files.length}`,
    ...enquiry.files.map((file) => `Secure file link: ${getEnv('PUBLIC_API_BASE', 'https://yn-build-civil-server.onrender.com')}/api/property-development/enquiries/${enquiry._id}/files/${file.fileId}`),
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
      const { customer, services, project, privacyConsent, website } = payload;
      if (website) return response.status(400).json({ error: 'Unable to submit this enquiry.' });
      if (!customer?.fullName || !customer?.email || !isEmail(customer.email) || !customer?.phone) return response.status(400).json({ error: 'Valid customer details are required.' });
      if (!Array.isArray(services) || services.length === 0) return response.status(400).json({ error: 'Select at least one service.' });
      if (!project?.location?.trim()) return response.status(400).json({ error: 'Project location is required.' });
      if (!allowedTimelines.has(project.timeline || '')) return response.status(400).json({ error: 'Select a valid project timeline.' });
      if (services.some((service) => !allowedServiceOptions[service.name] || !Array.isArray(service.selections) || service.selections.some((option) => !allowedServiceOptions[service.name].has(option)))) return response.status(400).json({ error: 'One or more service selections are invalid.' });
      if (privacyConsent !== true) return response.status(400).json({ error: 'Privacy consent is required.' });

      await connectDatabase();
      const recentDuplicate = await PropertyDevelopmentEnquiry.findOne({ 'customer.email': customer.email.trim().toLowerCase(), 'customer.phone': customer.phone.trim(), createdAt: { $gte: new Date(Date.now() - 30 * 1000) } }).lean();
      if (recentDuplicate) return response.status(409).json({ error: 'This enquiry was already submitted. Please wait before trying again.' });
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
      const enquiry = await PropertyDevelopmentEnquiry.create({ enquiryReference: createReference(), customer: { ...customer, email: customer.email.trim().toLowerCase() }, services, project: { location: project.location.trim(), timeline: project.timeline || '', additionalInformation: project.additionalInformation || '' }, privacyConsent: true, files });
      try { await sendAdminEmail(enquiry); await PropertyDevelopmentEnquiry.updateOne({ _id: enquiry._id }, { emailNotificationStatus: 'sent', emailNotificationSentAt: new Date(), emailNotificationError: '' }); } catch (emailError) { console.error(emailError.message); await PropertyDevelopmentEnquiry.updateOne({ _id: enquiry._id }, { emailNotificationStatus: 'failed', emailNotificationError: emailError.message }); }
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
  if (error.message?.includes('Unsupported file type')) return response.status(400).json({ error: 'Only PDF, JPG, JPEG, PNG, WEBP, DOC and DOCX files are supported.' });
  return next(error);
};
