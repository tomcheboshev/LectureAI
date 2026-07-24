import mongoose from "mongoose";

const { Schema } = mongoose;

// No `owner` — this is the app's one genuinely public, unauthenticated
// write surface (a landing-page contact form), so senders aren't
// necessarily registered users.
const ContactMessageSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 200 },
    subject: { type: String, required: true, trim: true, maxlength: 200 },
    message: { type: String, required: true, maxlength: 5000 },
    status: { type: String, enum: ["new", "read", "responded", "archived"], default: "new", index: true },
    adminNotes: { type: String, maxlength: 2000, default: null },
  },
  { timestamps: true }
);

ContactMessageSchema.index({ createdAt: -1 });

// Retention (see docs/gdpr-compliance.md): no `owner` link exists to sever
// on account deletion (this form is unauthenticated — a sender isn't
// necessarily a registered user, and even when they are, nothing
// correlates this document to their account beyond a matching email
// string), so a bounded retention window is the whole story here, not a
// two-part policy like SupportTicket's. 2 years, matching typical
// business-correspondence retention norms.
ContactMessageSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 365 * 2 });

export default mongoose.model("ContactMessage", ContactMessageSchema);
