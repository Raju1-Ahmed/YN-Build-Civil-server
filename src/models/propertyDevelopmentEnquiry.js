import mongoose from 'mongoose';

const serviceSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  selections: [{ type: String, trim: true }],
  otherDescription: { type: String, trim: true, default: '' },
  stage: { type: String, trim: true, default: '' },
  siteInformation: { type: String, trim: true, default: '' },
  asbestosStatus: { type: String, trim: true, default: '' },
  occupiedStatus: { type: String, trim: true, default: '' },
  propertyStage: { type: String, trim: true, default: '' },
}, { _id: false });

const fileSchema = new mongoose.Schema({
  fileId: mongoose.Schema.Types.ObjectId,
  filename: String,
  contentType: String,
  size: Number,
}, { _id: false });

const propertyDevelopmentEnquirySchema = new mongoose.Schema({
  enquiryReference: { type: String, required: true, unique: true, index: true },
  customer: {
    fullName: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true },
    phone: { type: String, required: true, trim: true },
    companyName: { type: String, trim: true, default: '' },
  },
  services: { type: [serviceSchema], required: true, validate: [(value) => value.length > 0, 'At least one service is required.'] },
  project: {
    suburb: { type: String, required: true, trim: true },
    postcode: { type: String, required: true, trim: true },
    fullAddress: { type: String, trim: true, default: '' },
    budget: { type: String, trim: true, default: '' },
    expectedSaleValue: { type: String, trim: true, default: '' },
    timeline: { type: String, trim: true, default: '' },
    additionalInformation: { type: String, trim: true, default: '' },
  },
  privacyConsent: { type: Boolean, required: true },
  files: { type: [fileSchema], default: [] },
  status: { type: String, enum: ['New', 'In Progress', 'Contacted', 'Closed'], default: 'New', index: true },
}, { timestamps: true });

export const PropertyDevelopmentEnquiry = mongoose.models.PropertyDevelopmentEnquiry
  || mongoose.model('PropertyDevelopmentEnquiry', propertyDevelopmentEnquirySchema);
