const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const bcrypt = require("bcryptjs");
const dotenv = require("dotenv");
const express = require("express");
const session = require("express-session");
const multer = require("multer");
const nodemailer = require("nodemailer");
const { PDFDocument, StandardFonts, rgb } = require("pdf-lib");
const fontkit = require("@pdf-lib/fontkit");
const xlsx = require("xlsx");
const ExcelJS = require("exceljs");
const JSZip = require("jszip");
const { createTemplatedDocxBuffer } = require("./report-docx");
const { approvedFlpQuery, matchesApprovedLearner, scopeLearnerQuery, approvedMatchIssues, flpDuplicateGuard, mergeApprovedFlpOptions, findActiveFlpDuplicate } = require("./approved-flp");

dotenv.config();

const { db, DB_CLIENT, ensureSchema } = require("./db");

const app = express();
app.disable("x-powered-by");
const PORT = Number(process.env.PORT || 3000);
const APP_BASE_URL = process.env.APP_BASE_URL || `http://localhost:${PORT}`;
const USE_SECURE_COOKIES = process.env.NODE_ENV === "production" || /^https:\/\//i.test(APP_BASE_URL);
if (USE_SECURE_COOKIES) app.set("trust proxy", 1);

const VERIFY_TOKEN_TTL_MS = Number(process.env.VERIFY_TOKEN_TTL_MS || 1000 * 60 * 30);
const RESEND_MIN_INTERVAL_MS = Number(process.env.RESEND_MIN_INTERVAL_MS || 1000 * 60);
const RESEND_WINDOW_MS = Number(process.env.RESEND_WINDOW_MS || 1000 * 60 * 15);
const RESEND_MAX_PER_WINDOW = Number(process.env.RESEND_MAX_PER_WINDOW || 3);
const MAX_LOGIN_FAILURES = Number(process.env.MAX_LOGIN_FAILURES || 5);
const LOCKOUT_DURATION_MS = Number(process.env.LOCKOUT_DURATION_MS || 1000 * 60 * 15);
const PASSWORD_HASH_ROUNDS = Math.min(14, Math.max(10, Number(process.env.PASSWORD_HASH_ROUNDS || 10)));
const REGISTRATION_RATE_LIMIT_MAX = Math.max(500, Number(process.env.REGISTRATION_RATE_LIMIT_MAX || 1000));
const REGISTRATION_MAX_IN_FLIGHT = Math.max(5, Number(process.env.REGISTRATION_MAX_IN_FLIGHT || 10));
const REGISTRATION_MAX_QUEUE = Math.max(500, Number(process.env.REGISTRATION_MAX_QUEUE || 1000));
const ADMIN_ACCESS_KEY = String(process.env.ADMIN_ACCESS_KEY || "").trim();
const ADMIN_EMAIL = normalizeEmail(process.env.ADMIN_EMAIL || "admin@adm.local");
const ADMIN_PASSWORD = String(process.env.ADMIN_PASSWORD || "Admin@12345!");
const ADMIN_FIRSTNAME = String(process.env.ADMIN_FIRSTNAME || "System").trim();
const ADMIN_LASTNAME = String(process.env.ADMIN_LASTNAME || "Administrator").trim();
const ADM_APPROVAL_PIN = "09912080396";
const DEFAULT_SMTP_FROM = String(process.env.SMTP_FROM || "adm.sdocebu@gmail.com").trim();
const DISTRICT_SCHOOL_XLSX_PATH = String(
  process.env.DISTRICT_SCHOOL_XLSX_PATH ||
    path.join(__dirname, "assets", "list of districts with schools.xlsx")
).trim();
const APPROVAL_REQUEST_UPLOAD_DIR = path.join(__dirname, "uploads", "approval-requests");
const ADM_APPROVAL_TEMPLATE_PATH = path.join(__dirname, "assets", "documents", "ADM-Approval.pdf");
const ADM_APPROVAL_FONT_PATH = path.join(__dirname, "assets", "fonts", "Bookman-Old-Style.ttf");
const ADM_APPROVAL_OUTPUT_DIR = path.join(__dirname, "uploads", "adm-approvals");
const PROFILE_IMAGE_UPLOAD_DIR = path.join(__dirname, "uploads", "profile-images");
const LEARNING_RESOURCE_UPLOAD_DIR = path.join(__dirname, "uploads", "learning-resources");

const districtSchoolReferenceCache = {
  sourceFile: "",
  mtimeMs: 0,
  districts: [],
  schoolsByDistrict: {}
};

fs.mkdirSync(APPROVAL_REQUEST_UPLOAD_DIR, { recursive: true });
fs.mkdirSync(ADM_APPROVAL_OUTPUT_DIR, { recursive: true });
fs.mkdirSync(PROFILE_IMAGE_UPLOAD_DIR, { recursive: true });
fs.mkdirSync(LEARNING_RESOURCE_UPLOAD_DIR, { recursive: true });

const approvalRequestUpload = multer({
  storage: multer.diskStorage({
    destination: function (req, file, cb) {
      cb(null, APPROVAL_REQUEST_UPLOAD_DIR);
    },
    filename: function (req, file, cb) {
      const ext = path.extname(String((file && file.originalname) || "")).toLowerCase();
      cb(null, `${Date.now()}-${crypto.randomUUID()}${ext}`);
    }
  }),
  limits: {
    fileSize: 10 * 1024 * 1024
  },
  fileFilter: function (req, file, cb) {
    const ext = path.extname(String((file && file.originalname) || "")).toLowerCase();
    if (ext !== ".pdf" || String(file.mimetype || "").toLowerCase() !== "application/pdf") {
      cb(new Error("Invalid file type. Only PDF files are allowed for FLP request documents. Word documents and images are not accepted."));
      return;
    }
    cb(null, true);
  }
});

const admRequestStreamClients = new Set();
const teacherAdmRequestStreamClients = new Set();

function broadcastAdmRequestUpdate(payload) {
  const message = `event: adm-request-created\ndata: ${JSON.stringify(payload || {})}\n\n`;
  for (const client of admRequestStreamClients) {
    try {
      client.write(message);
    } catch (error) {
      admRequestStreamClients.delete(client);
    }
  }
}

function broadcastTeacherAdmRequestStatusUpdate(requestorUserId, payload) {
  const targetUserId = String(requestorUserId || "").trim();
  if (!targetUserId) {
    return;
  }

  const message = `event: adm-request-updated\ndata: ${JSON.stringify(payload || {})}\n\n`;
  for (const client of teacherAdmRequestStreamClients) {
    if (!client || client.userId !== targetUserId) {
      continue;
    }

    try {
      client.response.write(message);
    } catch (error) {
      teacherAdmRequestStreamClients.delete(client);
    }
  }
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function createVerificationToken() {
  return crypto.randomBytes(32).toString("hex");
}

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function isStrongPassword(password) {
  const value = String(password || "");
  if (value.length < 8) return false;
  if (!/[A-Z]/.test(value)) return false;
  if (!/[a-z]/.test(value)) return false;
  if (!/[0-9]/.test(value)) return false;
  if (!/[^A-Za-z0-9]/.test(value)) return false;
  return true;
}

function formatDatabaseError(error, fallbackMessage) {
  const raw = String((error && error.message) || "").trim();
  if (!raw) return fallbackMessage;

  if (raw.includes("SQLITE_CONSTRAINT")) {
    if (raw.includes("UNIQUE constraint failed: users.email")) {
      return "Email is already registered.";
    }

    const notNullMatch = raw.match(/NOT NULL constraint failed: ([\w.]+)/i);
    if (notNullMatch) {
      const col = String(notNullMatch[1] || "").split(".").pop();
      return `Missing value for ${col}.`;
    }

    return "Database constraint violation.";
  }

  if (raw.includes("SQLITE_ERROR") && raw.toLowerCase().includes("no such column")) {
    return "Database schema is out of date. Please run migration.";
  }

  return fallbackMessage;
}

function deleteFileIfExists(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (error) {
    // Best-effort cleanup only.
  }
}

function resolveApprovalUploadPath(documentPath) {
  const relativePath = String(documentPath || "").trim().replace(/^[/\\]+/, "");
  if (!relativePath) return "";
  const normalized = path.normalize(relativePath);
  const absolute = path.resolve(__dirname, normalized);
  const uploadsRoot = path.resolve(APPROVAL_REQUEST_UPLOAD_DIR);
  if (!absolute.startsWith(uploadsRoot)) {
    return "";
  }
  return absolute;
}

function normalizeLearnerNameKey(...parts) {
  return parts
    .flat()
    .map((part) => String(part || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, " "))
    .join(" ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join("|");
}

function sendApprovalDocument(res, row, fields) {
  const storedData = getStoredFileBuffer(row && row[fields.data]);
  const diskPath = resolveApprovalUploadPath(row && row[fields.path]);
  const diskAvailable = Boolean(diskPath) && fs.existsSync(diskPath);
  if (!storedData && !diskAvailable) {
    return res.status(410).type("html").send('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Document unavailable</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:#f2f7f5;color:#123b58;font:16px Arial,sans-serif}.notice{max-width:580px;padding:28px;border:1px solid #cfe0df;border-radius:18px;background:#fff;text-align:center;box-shadow:0 12px 32px rgba(16,47,73,.1)}h1{margin:0 0 10px;font-size:1.4rem}p{color:#607789;line-height:1.55}</style></head><body><main class="notice"><h1>Earlier document is unavailable</h1><p>This file was uploaded before durable document storage was enabled and is no longer present on the server. Please ask the requester to submit it again. New documents will remain available after future deployments.</p></main></body></html>');
  }
  const fallbackName = path.basename(String((row && row[fields.path]) || "document"));
  const safeName = path.basename(String((row && row[fields.name]) || fallbackName || "document")).replace(/["\r\n]/g, "");
  const mimeType = String((row && row[fields.mime]) || "application/octet-stream");
  if (storedData) {
    res.type(mimeType);
    res.setHeader("Content-Disposition", `inline; filename="${safeName}"`);
    res.setHeader("Cache-Control", "private, no-store");
    return res.send(storedData);
  }
  res.type(mimeType);
  res.setHeader("Cache-Control", "private, no-store");
  return res.sendFile(diskPath, { headers: { "Content-Disposition": `inline; filename="${safeName}"` } });
}

function getActiveSchoolYear(referenceDate = new Date()) {
  const date = referenceDate instanceof Date ? referenceDate : new Date(referenceDate);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Manila", year: "numeric", month: "numeric" }).formatToParts(date);
  const year = Number(parts.find((part) => part.type === "year").value);
  const month = Number(parts.find((part) => part.type === "month").value);
  const startYear = month >= 6 ? year : year - 1;
  return `${startYear}-${startYear + 1}`;
}

function sanitizeUser(user) {
  return {
    id: user.id,
    email: user.email,
    role: String(user.role || "teacher").trim().toLowerCase(),
    firstname: user.firstname,
    lastname: user.lastname,
    middlename: user.middlename,
    district: user.district,
    school: user.school,
	username: user.username || "",
	lrn: user.lrn || "",
	account_type: user.account_type || "school",
	school_id: user.school_id || "",
	position: user.position || "",
	profile_image: user.profile_image_data ? `/api/profile-images/${encodeURIComponent(user.id)}?v=${encodeURIComponent(user.updated_at || "current")}` : (user.profile_image || ""),
	active_school_year: getActiveSchoolYear(),
	extension_name: user.extension_name || "",
	gender: user.gender || "",
	birth_date: user.birth_date || "",
	current_residence: user.current_residence || "",
	religion: user.religion || "",
	mother_tongue: user.mother_tongue || "",
	ethnicity: user.ethnicity || "",
	mothers_maiden_name: user.mothers_maiden_name || "",
	fathers_name: user.fathers_name || "",
	guardian_name: user.guardian_name || "",
	guardian_contact: user.guardian_contact || "",
	created_at: user.created_at || "",
	updated_at: user.updated_at || "",
    verified: Boolean(user.verified),
    approved: Boolean(user.approved),
    theme_preference: String(user.theme_preference || "light").trim().toLowerCase()
  };
}

function normalizeReferenceCell(value) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
}

function findHeaderIndex(rows) {
  for (let i = 0; i < rows.length; i += 1) {
    const row = Array.isArray(rows[i]) ? rows[i].map((cell) => normalizeReferenceCell(cell).toLowerCase()) : [];
    const districtIdx = row.findIndex((cell) => cell === "district" || cell.includes("district"));
    const schoolNameIdx = row.findIndex(
      (cell) => cell === "name of school" || (cell.includes("school") && !cell.includes("id"))
    );
    const schoolIdIdx = row.findIndex((cell) => cell === "school id" || (cell.includes("school") && cell.includes("id")));
    if (districtIdx >= 0 && schoolNameIdx >= 0) {
      return { rowIndex: i, districtIdx, schoolNameIdx, schoolIdIdx };
    }
  }

  return null;
}

function parseDistrictSchoolRows(rows) {
  const header = findHeaderIndex(rows);
  const districtToSchools = new Map();

  let startIndex = 0;
  let districtIdx = 0;
  let schoolNameIdx = 1;
  let schoolIdIdx = -1;

  if (header) {
    startIndex = header.rowIndex + 1;
    districtIdx = header.districtIdx;
    schoolNameIdx = header.schoolNameIdx;
    schoolIdIdx = header.schoolIdIdx;
  }

  for (let i = startIndex; i < rows.length; i += 1) {
    const row = Array.isArray(rows[i]) ? rows[i] : [];
    const district = normalizeReferenceCell(row[districtIdx]);
    const schoolName = normalizeReferenceCell(row[schoolNameIdx]);
    const schoolId = schoolIdIdx >= 0 ? normalizeReferenceCell(row[schoolIdIdx]) : "";

    if (!district || !schoolName) {
      continue;
    }

    if (!districtToSchools.has(district)) {
      districtToSchools.set(district, new Map());
    }

    const schoolMap = districtToSchools.get(district);
    if (!schoolMap.has(schoolName)) {
      schoolMap.set(schoolName, {
        id: schoolId,
        name: schoolName
      });
    }
  }

  const districts = Array.from(districtToSchools.keys()).sort((a, b) => a.localeCompare(b));
  const schoolsByDistrict = {};

  districts.forEach((district) => {
    schoolsByDistrict[district] = Array.from(districtToSchools.get(district).values()).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
  });

  return { districts, schoolsByDistrict };
}

function loadDistrictSchoolReference() {
  if (!DISTRICT_SCHOOL_XLSX_PATH) {
    throw new Error("DISTRICT_SCHOOL_XLSX_PATH is not configured.");
  }

  const stat = fs.statSync(DISTRICT_SCHOOL_XLSX_PATH);
  if (
    districtSchoolReferenceCache.sourceFile === DISTRICT_SCHOOL_XLSX_PATH &&
    districtSchoolReferenceCache.mtimeMs === stat.mtimeMs
  ) {
    return {
      sourceFile: districtSchoolReferenceCache.sourceFile,
      districts: districtSchoolReferenceCache.districts,
      schoolsByDistrict: districtSchoolReferenceCache.schoolsByDistrict
    };
  }

  const workbook = xlsx.readFile(DISTRICT_SCHOOL_XLSX_PATH);
  const firstSheetName = workbook.SheetNames[0];

  if (!firstSheetName) {
    throw new Error("No worksheet found in district-school Excel file.");
  }

  const worksheet = workbook.Sheets[firstSheetName];
  const rows = xlsx.utils.sheet_to_json(worksheet, {
    header: 1,
    raw: false,
    defval: ""
  });

  const parsed = parseDistrictSchoolRows(rows);

  districtSchoolReferenceCache.sourceFile = DISTRICT_SCHOOL_XLSX_PATH;
  districtSchoolReferenceCache.mtimeMs = stat.mtimeMs;
  districtSchoolReferenceCache.districts = parsed.districts;
  districtSchoolReferenceCache.schoolsByDistrict = parsed.schoolsByDistrict;

  return {
    sourceFile: districtSchoolReferenceCache.sourceFile,
    districts: districtSchoolReferenceCache.districts,
    schoolsByDistrict: districtSchoolReferenceCache.schoolsByDistrict
  };
}

async function ensureAdminAccount() {
  const nowIso = new Date().toISOString();
  const existingAdmin = await db("users")
    .whereRaw("LOWER(email) = ?", [ADMIN_EMAIL])
    .first();

  const adminPayload = {
    email: ADMIN_EMAIL,
    password_hash: await bcrypt.hash(ADMIN_PASSWORD, 12),
    firstname: ADMIN_FIRSTNAME || "System",
    lastname: ADMIN_LASTNAME || "Administrator",
    middlename: "",
    district: "System",
    school: "System",
    role: "admin",
    verified: true,
    approved: true,
    verification_token_hash: null,
    verification_token_expires_at: null,
    verification_email_sent_at: null,
    resend_window_started_at: null,
    resend_count: 0,
    failed_login_count: 0,
    lockout_until: null,
    updated_at: nowIso
  };

  if (!existingAdmin) {
    await db("users").insert({
      id: crypto.randomUUID(),
      created_at: nowIso,
      ...adminPayload
    });
    console.log(`Admin account created: ${ADMIN_EMAIL}`);
    return;
  }

  await db("users")
    .where({ id: existingAdmin.id })
    .update({
      role: "admin",
      approved: true,
      verified: true,
      updated_at: nowIso
    });
}

function hasSmtpConfig() {
  const provider = String(process.env.SMTP_PROVIDER || "gmail").toLowerCase();

  if (provider === "gmail") {
    return Boolean(process.env.SMTP_USER && process.env.SMTP_PASS);
  }

  return (
    process.env.SMTP_HOST &&
    process.env.SMTP_PORT &&
    process.env.SMTP_USER &&
    process.env.SMTP_PASS
  );
}

function getTransporter() {
  const provider = String(process.env.SMTP_PROVIDER || "gmail").toLowerCase();

  if (provider === "gmail") {
    return nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS
      }
    });
  }

  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT),
    secure: String(process.env.SMTP_SECURE || "false") === "true",
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  });
}

async function sendVerificationEmail({ email, firstname, token }) {
  const verifyLink = `${APP_BASE_URL}/verify.html?token=${encodeURIComponent(token)}&email=${encodeURIComponent(email)}`;

  const transporter = getTransporter();
  await transporter.sendMail({
    from: DEFAULT_SMTP_FROM,
    to: email,
    subject: "Verify your ADM Dashboard account",
    html: `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #1f2a22;">
        <h2 style="margin-bottom: 8px;">Welcome${firstname ? `, ${firstname}` : ""}</h2>
        <p style="margin-top: 0;">Please verify your account by clicking the button below.</p>
        <p>
          <a href="${verifyLink}" style="display: inline-block; padding: 10px 18px; border-radius: 8px; background: #17603b; color: #ffffff; text-decoration: none; font-weight: 700;">
            Verify Account
          </a>
        </p>
        <p>If the button does not work, open this link:</p>
        <p><a href="${verifyLink}">${verifyLink}</a></p>
        <p>This link expires in 30 minutes.</p>
      </div>
    `
  });
}

async function sendApprovalRequestStatusEmail({ email, requestorName, learnerName, status, reviewNote }) {
  if (!hasSmtpConfig()) {
    return false;
  }

  const normalizedStatus = String(status || "pending").trim().toLowerCase() || "pending";
  const titleStatus = getStatusLabel(normalizedStatus);
  const transporter = getTransporter();

  await transporter.sendMail({
    from: DEFAULT_SMTP_FROM,
    to: email,
    subject: `ADM Request ${titleStatus}: ${learnerName}`,
    html: `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #1f2a22;">
        <h2 style="margin-bottom: 8px;">ADM Request ${titleStatus}</h2>
        <p>Hello${requestorName ? ` ${requestorName}` : ""},</p>
        <p>Your ADM request for <strong>${learnerName}</strong> has been marked as <strong>${titleStatus}</strong>.</p>
        ${reviewNote ? `<p><strong>Result / Note:</strong> ${String(reviewNote).replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>` : ""}
        ${normalizedStatus === "disapproved" ? "<p>Please complete the required corrections and submit a new ADM request with the updated documents.</p>" : ""}
        <p>Please log in to the ADM system for the latest request details.</p>
      </div>
    `
  });

  return true;
}

async function sendAdmRequestStatusEmail({ email, requestorName, status, reviewNote, requestDate, approvedAt, district, school, admFocal, approvalPdfPath }) {
  if (!hasSmtpConfig()) {
    return false;
  }

  const titleStatus = getStatusLabel(status);
  const transporter = getTransporter();

  let subject = `ADM Request ${titleStatus}`;
  let htmlContent = `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #1f2a22;">
        <h2 style="margin-bottom: 8px;">ADM Request ${titleStatus}</h2>
        <p>Hello${requestorName ? ` ${requestorName}` : ""},</p>
        <p>Your ADM request has been marked as <strong>${titleStatus}</strong>.</p>
        <p><strong>Date:</strong> ${String(requestDate || "N/A").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>
        <p><strong>District:</strong> ${String(district || "N/A").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>
        <p><strong>School:</strong> ${String(school || "N/A").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>
        <p><strong>ADM Focal:</strong> ${String(admFocal || "N/A").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>
        ${reviewNote ? `<p><strong>Result / Note:</strong> ${String(reviewNote).replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>` : ""}
        ${String(status || "").trim().toLowerCase() === "disapproved" ? "<p>Please complete the required corrections and submit a new ADM request with the updated documents.</p>" : ""}
        <p>Please log in to the ADM system for the latest request details.</p>
      </div>
    `;

  // Use special approval template when status is approved
  if (String(status || "").trim().toLowerCase() === "approved") {
    subject = "APPROVAL OF REQUEST FOR ADM IMPLEMENTATION";
    htmlContent = `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #1f2a22;">
        <p>Sir/Madam,</p>
        <p>Good day.</p>
        <p>This is to inform you that the request for the learner to be considered under the Alternative Delivery Mode (ADM) has been <strong>APPROVED</strong>.</p>
        <p><strong>Approval Date:</strong> ${formatIsoOrDateToLongDate(approvedAt)} (Philippine time)</p>
        <p>Your printable approval letter is attached as a PDF. A copy is also available from your ADM account under Download Approval (PDF).</p>
        <p>The learner may now proceed with the necessary arrangements and comply with the requirements set by the school for the implementation of ADM. Please ensure close coordination with the assigned teacher/adviser to monitor the learner's progress and provide the necessary support throughout the process.</p>
        <p>Should you have any questions or require further clarification, please feel free to email <strong>adm.sdocebu@gmail.com</strong>.</p>
        <p>Thank you.</p>
        <br>
        <p>Sincerely,</p>
        <br>
        <p><strong>DR. JENNIFER O. ARTIAGA</strong><br>Education Program Supervisor - Filipino / ADM Coordinator<br><a href="mailto:jennifer.artiaga001@deped.gov.ph">jennifer.artiaga001@deped.gov.ph</a></p>
      </div>
    `;
  }

  const approvalAttachmentPath = approvalPdfPath
    ? path.join(__dirname, String(approvalPdfPath).replace(/^[/\\]+/, ""))
    : "";

  await transporter.sendMail({
    from: DEFAULT_SMTP_FROM,
    to: email,
    subject: subject,
    html: htmlContent,
    attachments: approvalAttachmentPath && fs.existsSync(approvalAttachmentPath)
      ? [{ filename: "ADM-Approval-Letter.pdf", path: approvalAttachmentPath, contentType: "application/pdf" }]
      : []
  });

  return true;
}

function formatIsoOrDateToLongDate(value) {
  if (!value) return "N/A";
  const d = new Date(value);
  if (!Number.isNaN(d.getTime())) {
    return d.toLocaleDateString("en-US", {
      timeZone: "Asia/Manila",
      year: "numeric",
      month: "long",
      day: "numeric"
    });
  }

  const parts = String(value).split("-");
  if (parts.length === 3) {
    const parsed = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleDateString("en-US", {
        year: "numeric",
        month: "long",
        day: "numeric"
      });
    }
  }

  return String(value);
}

async function createAdmApprovalPdf({ requestId, requestDate, approvedAt, requestorName, district, school, admFocal }) {
  if (!approvedAt || Number.isNaN(new Date(approvedAt).getTime())) {
    throw new Error("A recorded approval date is required to prepare the approval PDF.");
  }
  if (!fs.existsSync(ADM_APPROVAL_TEMPLATE_PATH)) {
    throw new Error("ADM approval template PDF not found.");
  }

  if (!fs.existsSync(ADM_APPROVAL_FONT_PATH)) {
    throw new Error("Bookman Old Style font file not found.");
  }

  const templateBytes = fs.readFileSync(ADM_APPROVAL_TEMPLATE_PATH);
  const pdfDoc = await PDFDocument.load(templateBytes);
  pdfDoc.registerFontkit(fontkit);
  const pages = pdfDoc.getPages();
  const page = pages[0];
  const fontBytes = fs.readFileSync(ADM_APPROVAL_FONT_PATH);
  const bookmanFont = await pdfDoc.embedFont(fontBytes, { subset: true });

  // Fill only the blank after "Approval Date:" in the supplied two-page letter.
  // Coordinates and 11pt font match the existing label; retain all other content.
  page.drawText(formatIsoOrDateToLongDate(approvedAt), {
    x: 140,
    y: 654.55,
    size: 11,
    font: bookmanFont,
    color: rgb(0, 0, 0)
  });

  const outputName = `adm-approval-${String(requestId)}.pdf`;
  const outputFsPath = path.join(ADM_APPROVAL_OUTPUT_DIR, outputName);
  const outputRelPath = path.posix.join("uploads", "adm-approvals", outputName);
  const outputBytes = await pdfDoc.save();
  fs.writeFileSync(outputFsPath, outputBytes);

  return outputRelPath;
}

function getRetryAfterSeconds(nextAllowedAtMs) {
  const seconds = Math.ceil((nextAllowedAtMs - Date.now()) / 1000);
  return seconds > 0 ? seconds : 1;
}

function getVerificationResendState(user) {
  const now = Date.now();
  const lastSent = Number(user.verification_email_sent_at || 0);
  const windowStart = Number(user.resend_window_started_at || 0);
  const currentCount = Number(user.resend_count || 0);

  if (lastSent > 0 && now - lastSent < RESEND_MIN_INTERVAL_MS) {
    return {
      allowed: false,
      reason: "cooldown",
      retryAfterSeconds: getRetryAfterSeconds(lastSent + RESEND_MIN_INTERVAL_MS)
    };
  }

  if (windowStart > 0 && now - windowStart < RESEND_WINDOW_MS) {
    if (currentCount >= RESEND_MAX_PER_WINDOW) {
      return {
        allowed: false,
        reason: "window-limit",
        retryAfterSeconds: getRetryAfterSeconds(windowStart + RESEND_WINDOW_MS)
      };
    }

    return {
      allowed: true,
      nextWindowStart: windowStart,
      nextCount: currentCount + 1
    };
  }

  return {
    allowed: true,
    nextWindowStart: now,
    nextCount: 1
  };
}

const STUDENT_ONLINE_WINDOW_MS = 75 * 1000;

function getStudentPresence(user, now = Date.now()) {
  const lastSeenAt = String((user && user.last_seen_at) || "").trim();
  const lastSeenTime = Date.parse(lastSeenAt);
  const hasActiveLogin = Boolean(String((user && user.active_session_id) || "").trim());
  const online = Boolean(hasActiveLogin && lastSeenAt && Number.isFinite(lastSeenTime) && now - lastSeenTime <= STUDENT_ONLINE_WINDOW_MS);
  return { online, last_seen_at: lastSeenAt || null };
}

class KnexSessionStore extends session.Store {
  get(sid, callback) {
    db("sessions").where({ sid }).first().then(async (row) => {
      if (!row) return callback(null, null);
      if (Number(row.expires_at || 0) <= Date.now()) {
        await db("sessions").where({ sid }).delete();
        return callback(null, null);
      }
      try {
        return callback(null, JSON.parse(row.data));
      } catch (error) {
        await db("sessions").where({ sid }).delete();
        return callback(null, null);
      }
    }).catch(callback);
  }

  set(sid, value, callback) {
    const expiresAt = value && value.cookie && value.cookie.expires
      ? new Date(value.cookie.expires).getTime()
      : Date.now() + 24 * 60 * 60 * 1000;
    const data = JSON.stringify(value);
    db("sessions").insert({ sid, data, expires_at: expiresAt }).onConflict("sid").merge({ data, expires_at: expiresAt })
      .then(() => callback && callback(null)).catch((error) => callback && callback(error));
  }

  destroy(sid, callback) {
    db("sessions").where({ sid }).delete().then(() => callback && callback(null)).catch((error) => callback && callback(error));
  }

  touch(sid, value, callback) {
    const expiresAt = value && value.cookie && value.cookie.expires
      ? new Date(value.cookie.expires).getTime()
      : Date.now() + 24 * 60 * 60 * 1000;
    db("sessions").where({ sid }).update({ expires_at: expiresAt })
      .then(() => callback && callback(null)).catch((error) => callback && callback(error));
  }
}

const sessionStore = new KnexSessionStore();
const expiredSessionCleanup = setInterval(() => {
  db("sessions").where("expires_at", "<=", Date.now()).delete().catch(() => {});
}, 60 * 60 * 1000);
expiredSessionCleanup.unref();

app.use(express.json({ limit: "10mb" }));
app.use(
  session({
    name: "adm.sid",
    secret: process.env.SESSION_SECRET || "dev-session-secret-change-me",
	store: sessionStore,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: USE_SECURE_COOKIES,
      maxAge: 1000 * 60 * 60 * 24
    }
  })
);
const GENERATED_EXCEL_TEMPLATE_PATH = path.join(__dirname, "assets", "document-template-generated-excel.xlsx");

function excelColumnName(columnNumber) {
  let name = "";
  let number = Math.max(1, Number(columnNumber) || 1);
  while (number > 0) {
    const remainder = (number - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    number = Math.floor((number - 1) / 26);
  }
  return name;
}

async function hasActiveAccountSession(req) {
  const userId = String((req.session && req.session.userId) || "").trim();
  const loginToken = String((req.session && req.session.loginToken) || "").trim();
  if (!userId || !loginToken) return null;
  const user = await db("users").where({ id: userId }).first();
  if (!user || String(user.active_session_id || "") !== loginToken) return null;
  return user;
}

async function createTemplatedExcelBuffer({ title, sheetName, rows, emptyRow }) {
  return createTemplatedDocxBuffer({ title, rows, emptyRow });
}

app.get("/api/reference/district-schools", (req, res) => {
  try {
    const data = loadDistrictSchoolReference();
    return res.json(data);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return res.status(404).json({
        message: "District-school Excel file not found.",
        expectedPath: DISTRICT_SCHOOL_XLSX_PATH
      });
    }

    return res.status(500).json({
      message: "Failed to load district-school reference data.",
      detail: error.message
    });
  }
});

const registrationWindows = new Map();
const registrationWindowCleanup = setInterval(() => {
  const cutoff = Date.now() - 15 * 60 * 1000;
  registrationWindows.forEach((value, key) => {
    if (Number(value.startedAt || 0) < cutoff) registrationWindows.delete(key);
  });
}, 15 * 60 * 1000);
registrationWindowCleanup.unref();
function limitRegistrationTraffic(req, res, next) {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const maximumAttempts = REGISTRATION_RATE_LIMIT_MAX;
  const key = String(req.ip || req.socket.remoteAddress || "unknown");
  const current = registrationWindows.get(key);
  if (!current || now - current.startedAt >= windowMs) {
    registrationWindows.set(key, { startedAt: now, count: 1 });
    return next();
  }
  current.count += 1;
  if (current.count > maximumAttempts) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil((current.startedAt + windowMs - now) / 1000))));
    return res.status(429).json({ message: "Too many registration attempts. Please wait a few minutes and try again." });
  }
  return next();
}

let activeRegistrations = 0;
const registrationQueue = [];
function releaseRegistrationSlot() {
  activeRegistrations = Math.max(0, activeRegistrations - 1);
  const next = registrationQueue.shift();
  if (next) {
    activeRegistrations += 1;
    next();
  }
}
function limitConcurrentRegistrations(req, res, next) {
  const enter = () => {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      releaseRegistrationSlot();
    };
    res.once("finish", release);
    res.once("close", release);
    next();
  };
  if (activeRegistrations < REGISTRATION_MAX_IN_FLIGHT) {
    activeRegistrations += 1;
    return enter();
  }
  if (registrationQueue.length >= REGISTRATION_MAX_QUEUE) {
    res.setHeader("Retry-After", "10");
    return res.status(503).json({ message: "Registration is temporarily at capacity. Please retry in a few seconds." });
  }
  registrationQueue.push(enter);
}

app.post("/api/auth/register", limitRegistrationTraffic, limitConcurrentRegistrations, async (req, res) => {
  try {
    const {
      email,
      password,
      confirmPassword,
      firstname,
      lastname,
      middlename,
      district,
      school,
	  isSupervisor,
	  accountType,
	  username,
	  lrn,
	  schoolId,
	  position
    } = req.body || {};

	const normalizedAccountType = String(accountType || "school").trim().toLowerCase();
	const normalizedPosition = String(position || (normalizedAccountType === "student" ? "student" : "teacher")).trim().toLowerCase();
	if (!email || !password || !confirmPassword || !firstname || !lastname || !district || !school || !username) {
      return res.status(400).json({ message: "Missing required fields." });
    }
	if (!/^(school|student)$/.test(normalizedAccountType)) {
	  return res.status(400).json({ message: "Invalid account type." });
	}
	if (normalizedAccountType === "student" && !/^\d{12}$/.test(String(lrn || ""))) {
	  return res.status(400).json({ message: "LRN must contain exactly 12 digits." });
	}
	if (normalizedAccountType === "school" && !String(schoolId || "").trim()) {
	  return res.status(400).json({ message: "School ID is required." });
	}
	if (normalizedAccountType === "school" && !["teacher", "principal", "supervisor"].includes(normalizedPosition)) {
	  return res.status(400).json({ message: "Select a valid position: Teacher, School Principal, or District Supervisor." });
	}

    if (password !== confirmPassword) {
      return res.status(400).json({ message: "Password and confirm password do not match." });
    }

    if (!isStrongPassword(password)) {
      return res.status(400).json({
        message: "Password must be at least 8 characters and include uppercase, lowercase, number, and special character."
      });
    }

    const normalizedEmail = normalizeEmail(email);
    const requestedSupervisor =
      isSupervisor === true ||
      String(isSupervisor || "").trim().toLowerCase() === "yes" ||
      String(isSupervisor || "").trim().toLowerCase() === "true";
    const requestedRole = normalizedPosition === "principal" ? "principal" : (normalizedPosition === "supervisor" || requestedSupervisor) ? "supervisor" : "teacher";
	const normalizedUsername = String(username || "").trim().toLowerCase();
	const [existing, usernameOwner] = await Promise.all([
	  db("users").where({ email: normalizedEmail }).first(),
	  db("users").whereRaw("LOWER(username) = ?", [normalizedUsername]).first()
	]);
	if (usernameOwner && (!existing || usernameOwner.id !== existing.id)) {
	  return res.status(409).json({ message: "Username is already registered." });
	}

    if (existing && Boolean(existing.approved)) {
      return res.status(409).json({ message: "Account already exists and is approved." });
    }

    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const passwordHash = await bcrypt.hash(password, PASSWORD_HASH_ROUNDS);

    const basePayload = {
      email: normalizedEmail,
      password_hash: passwordHash,
      firstname: String(firstname).trim(),
      lastname: String(lastname).trim(),
      middlename: String(middlename || "").trim(),
      district: String(district).trim(),
      school: String(school).trim(),
	  account_type: normalizedAccountType,
	  username: normalizedUsername,
	  lrn: normalizedAccountType === "student" ? String(lrn).trim() : null,
	  school_id: normalizedAccountType === "school" ? String(schoolId).trim() : null,
	  position: normalizedAccountType === "student" ? "Student" : requestedRole === "principal" ? "School Principal" : requestedRole === "supervisor" ? "District Supervisor" : "Teacher",
	  role: normalizedAccountType === "student" ? "student" : requestedRole,
      verified: true,
      approved: false,
      verification_token_hash: null,
      verification_token_expires_at: null,
      verification_email_sent_at: null,
      resend_window_started_at: now,
        resend_count: 0,
      updated_at: nowIso
    };

    if (existing) {
      await db("users").where({ id: existing.id }).update(basePayload);
    } else {
      await db("users").insert({
        id: crypto.randomUUID(),
        ...basePayload,
        created_at: nowIso
      });
    }

    return res.json({
      message: "Account request submitted. Please wait for admin approval.",
      email: normalizedEmail
    });
  } catch (error) {
    const databaseMessage = String((error && error.message) || "").toLowerCase();
    const duplicate = /unique|duplicate/.test(databaseMessage);
    return res.status(duplicate ? 409 : 500).json({ message: formatDatabaseError(error, "Failed to register account."), detail: error.message });
  }
});

app.post("/api/auth/resend-verification", async (req, res) => {
  return res.status(410).json({ message: "Email verification is disabled. Await admin approval." });
});

app.post("/api/auth/verify", async (req, res) => {
  return res.status(410).json({ message: "Email verification is disabled. Await admin approval." });
});

app.post("/api/auth/login", async (req, res) => {
  const email = normalizeEmail((req.body || {}).email);
  const password = String((req.body || {}).password || "");

  if (!email || !password) {
    return res.status(400).json({ message: "Username or email and password are required." });
  }

	const user = await db("users")
	  .whereRaw("LOWER(email) = ?", [email])
	  .orWhereRaw("LOWER(username) = ?", [email])
	  .first();
  if (!user) {
    return res.status(401).json({ message: "Invalid credentials." });
  }

  const now = Date.now();
  const lockoutUntil = Number(user.lockout_until || 0);
  if (lockoutUntil > now) {
    return res.status(423).json({
      message: "Account is temporarily locked due to repeated failed login attempts.",
      retryAfterSeconds: Math.ceil((lockoutUntil - now) / 1000)
    });
  }

  const isMatch = await bcrypt.compare(password, user.password_hash);
  if (!isMatch) {
    const nextFailures = Number(user.failed_login_count || 0) + 1;

    if (nextFailures >= MAX_LOGIN_FAILURES) {
      const newLockoutUntil = now + LOCKOUT_DURATION_MS;
      await db("users")
        .where({ id: user.id })
        .update({
          failed_login_count: 0,
          lockout_until: newLockoutUntil,
          updated_at: new Date(now).toISOString()
        });

      return res.status(423).json({
        message: "Account is temporarily locked due to repeated failed login attempts.",
        retryAfterSeconds: Math.ceil(LOCKOUT_DURATION_MS / 1000)
      });
    }

    await db("users")
      .where({ id: user.id })
      .update({
        failed_login_count: nextFailures,
        updated_at: new Date(now).toISOString()
      });

    return res.status(401).json({
      message: "Invalid credentials.",
      attemptsRemaining: MAX_LOGIN_FAILURES - nextFailures
    });
  }

  const role = String(user.role || "teacher").trim().toLowerCase();

  if (role !== "admin" && !Boolean(user.approved)) {
    return res.status(403).json({ message: "Account is pending admin approval." });
  }

	const loginToken = crypto.randomBytes(32).toString("hex");
  await db("users")
    .where({ id: user.id })
    .update({
      failed_login_count: 0,
      lockout_until: null,
	  active_session_id: loginToken,
      updated_at: new Date(now).toISOString()
    });

  req.session.userId = user.id;
  req.session.role = role;
  req.session.loginToken = loginToken;
  req.session.pendingGuideDownload = true;
  req.session.guideDownloadOffer = null;
  return res.json({ message: "Logged in.", user: sanitizeUser(user) });
});

const learningResourceUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, LEARNING_RESOURCE_UPLOAD_DIR),
    filename: (req, file, cb) => cb(null, `${Date.now()}-${crypto.randomUUID()}${path.extname(String(file.originalname || "")).toLowerCase()}`)
  }),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = [".pdf", ".doc", ".docx", ".ppt", ".pptx", ".xls", ".xlsx", ".png", ".jpg", ".jpeg", ".zip"];
    const extension = path.extname(String(file.originalname || "")).toLowerCase();
    if (!allowed.includes(extension)) return cb(new Error("Upload a PDF, Office document, image, or ZIP file."));
    cb(null, true);
  }
});

app.get("/api/auth/me", async (req, res) => {
  if (!req.session.userId) {
    return res.status(401).json({ message: "Not logged in." });
  }

  const user = await hasActiveAccountSession(req);
  if (!user) {
    req.session.destroy(() => {});
    return res.status(401).json({ message: "Session expired or this account was signed in on another device." });
  }

  return res.json({ user: sanitizeUser(user) });
});

app.put("/api/account/profile", requireLogin, async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first();
    if (!user) return res.status(404).json({ message: "User account not found." });

    const firstname = String((req.body || {}).firstname || "").trim();
    const middlename = String((req.body || {}).middlename || "").trim();
    const lastname = String((req.body || {}).lastname || "").trim();
    const email = String((req.body || {}).email || "").trim().toLowerCase();
    const district = String((req.body || {}).district || "").trim();
    const school = String((req.body || {}).school || "").trim();
    const position = String((req.body || {}).position || user.position || "").trim();
    const assignmentKey=value=>String(value || '').normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
    if(String(user.role || '').trim().toLowerCase()==='supervisor' && assignmentKey(district)!==assignmentKey(user.district)) {
      return res.status(403).json({message:'Your assigned district can only be changed by an administrator.'});
    }

    if (!firstname || !lastname || !email || !district || !school) {
      return res.status(400).json({ message: "First name, last name, email, district, and school are required." });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ message: "Enter a valid email address." });
    }

    const duplicate = await db("users").whereRaw("LOWER(email) = ?", [email]).whereNot({ id: user.id }).first("id");
    if (duplicate) return res.status(409).json({ message: "That email address is already used by another account." });

    const updatedAt = new Date().toISOString();
    await db("users").where({ id: user.id }).update({
      firstname,
      middlename,
      lastname,
      email,
      district,
      school,
      position,
      updated_at: updatedAt
    });

    const updatedUser = await db("users").where({ id: user.id }).first();
    return res.json({ message: "Account information updated successfully.", user: sanitizeUser(updatedUser) });
  } catch (error) {
    return res.status(500).json({ message: formatDatabaseError(error, "Unable to update account information."), detail: error.message });
  }
});

app.post("/api/presence/heartbeat", requireLogin, async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first("id", "role");
    if (!user) return res.json({ tracked: false });
    const lastSeenAt = new Date().toISOString();
    await db("users").where({ id: user.id }).update({ last_seen_at: lastSeenAt });
    return res.json({ tracked: true, online: true, last_seen_at: lastSeenAt });
  } catch (error) {
    return res.status(500).json({ message: "Unable to update account presence." });
  }
});

app.post("/api/auth/logout", async (req, res) => {
  const userId = String((req.session && req.session.userId) || "").trim();
  const loginToken = String((req.session && req.session.loginToken) || "").trim();
  if (userId && loginToken) {
    await db("users").where({ id: userId, active_session_id: loginToken }).update({ active_session_id: null, updated_at: new Date().toISOString() });
  }
  req.session.destroy(() => {
    res.clearCookie("adm.sid");
    res.json({ message: "Logged out." });
  });
});

app.post("/api/user/theme", async (req, res) => {
  try {
    if (!req.session.userId) {
      return res.status(401).json({ message: "Not logged in." });
    }

    const { theme_preference } = req.body || {};
    if (!theme_preference || !["light", "dark"].includes(theme_preference)) {
      return res.status(400).json({ message: "Invalid theme preference. Must be 'light' or 'dark'." });
    }

    const user = await db("users").where({ id: req.session.userId }).first();
    if (!user) {
      return res.status(404).json({ message: "User not found." });
    }

    await db("users")
      .where({ id: req.session.userId })
      .update({
        theme_preference: theme_preference,
        updated_at: new Date().toISOString()
      });

    return res.json({ message: "Theme preference updated.", theme_preference: theme_preference });
  } catch (error) {
    return res.status(500).json({ message: "Failed to update theme preference.", detail: error.message });
  }
});

async function requireAdmin(req, res, next) {
  if (req.session && req.session.userId) {
    try {
	  const sessionUser = await hasActiveAccountSession(req);
      const currentRole = String((sessionUser || {}).role || "").trim().toLowerCase();
      if (currentRole === "admin") {
        req.session.role = currentRole;
        return next();
      }
    } catch (error) {
      return res.status(500).json({ message: "Unable to verify administrator access.", detail: error.message });
    }
  }

  const headerKey = String(req.headers["x-admin-key"] || "");
  const queryKey = String(req.query.adminKey || "");
  const bodyKey = String((req.body || {}).adminKey || "");
  const provided = headerKey || queryKey || bodyKey;

  if (!provided || provided !== ADMIN_ACCESS_KEY) {
    return res.status(401).json({ message: "Unauthorized admin access." });
  }

  return next();
}

async function resolveAdminReviewerContext(req) {
  const sessionUserId = String((((req || {}).session || {}).userId) || "").trim();
  if (!sessionUserId) {
    return {
      reviewerName: "Administrator",
      reviewerUserId: null
    };
  }

  const adminUser = await db("users")
    .where({ id: sessionUserId })
    .first("firstname", "lastname", "middlename");
  const reviewerName = [
    String((adminUser || {}).lastname || "").trim(),
    String((adminUser || {}).firstname || "").trim(),
    String((adminUser || {}).middlename || "").trim()
  ]
    .filter(Boolean)
    .join(", ");

  return {
    reviewerName: reviewerName || "Administrator",
    reviewerUserId: sessionUserId
  };
}

async function requireSupervisorOrAdmin(req, res, next) {
  if (req.session && req.session.userId) {
	const sessionUser = await hasActiveAccountSession(req);
	const sessionRole = String((sessionUser || {}).role || "").trim().toLowerCase();
    if (sessionRole === "admin" || sessionRole === "supervisor") {
	  req.session.role = sessionRole;
      return next();
    }
  }

  const headerKey = String(req.headers["x-admin-key"] || "");
  const queryKey = String(req.query.adminKey || "");
  const bodyKey = String((req.body || {}).adminKey || "");
  const provided = headerKey || queryKey || bodyKey;

  if (!provided || provided !== ADMIN_ACCESS_KEY) {
    return res.status(401).json({ message: "Unauthorized access." });
  }

  return next();
}

async function requireReportAccess(req, res, next) {
  try {
    const sessionUser = await hasActiveAccountSession(req);
    const role = String((sessionUser || {}).role || "").trim().toLowerCase();
    if (!sessionUser || !["admin", "supervisor", "principal"].includes(role)) {
      return res.status(403).json({ message: "Reports are available only to administrators, district supervisors, and school principals." });
    }
    req.session.role = role;
    req.reportUser = sessionUser;
    return next();
  } catch (error) {
    return res.status(500).json({ message: "Unable to verify report access.", detail: error.message });
  }
}

app.get("/api/admin/pending-users", requireAdmin, async (req, res) => {
  const users = await db("users")
    .where({ approved: false })
    .select("id", "email", "firstname", "lastname", "middlename", "district", "school", "created_at")
    .orderBy("created_at", "asc");

  return res.json({ users });
});

app.get("/api/admin/pending-users/export", requireAdmin, async (req, res) => {
  try {
    const users = await db("users")
      .where({ approved: false })
      .select("firstname", "middlename", "lastname", "email", "district", "school", "created_at")
      .orderBy("created_at", "asc");

    const rows = users.map((user) => ({
      Firstname: String(user.firstname || "").trim(),
      Middlename: String(user.middlename || "").trim(),
      Lastname: String(user.lastname || "").trim(),
      Email: String(user.email || "").trim(),
      District: String(user.district || "").trim(),
      School: String(user.school || "").trim(),
      CreatedAt: String(user.created_at || "").trim()
    }));

    const fileBuffer = await createTemplatedExcelBuffer({
      title: "Pending User Accounts",
      sheetName: "Pending Users",
      rows,
      emptyRow: { Firstname: "", Middlename: "", Lastname: "", Email: "", District: "", School: "", CreatedAt: "" }
    });

    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    res.setHeader("Content-Disposition", `attachment; filename="pending-users-${Date.now()}.docx"`);
    return res.send(fileBuffer);
  } catch (error) {
    return res.status(500).json({ message: "Failed to export pending users.", detail: error.message });
  }
});

app.post("/api/admin/preview-pending-users-from-excel", requireAdmin, async (req, res) => {
  try {
    const fileBase64 = String((req.body || {}).fileBase64 || "").trim();
    if (!fileBase64) {
      return res.status(400).json({ message: "fileBase64 is required." });
    }

    const fileBuffer = Buffer.from(fileBase64, "base64");
    const workbook = xlsx.read(fileBuffer, { type: "buffer" });
    const firstSheetName = workbook.SheetNames[0];

    if (!firstSheetName) {
      return res.status(400).json({ message: "No worksheet found in uploaded Excel file." });
    }

    const worksheet = workbook.Sheets[firstSheetName];
    const rows = xlsx.utils.sheet_to_json(worksheet, { raw: false, defval: "" });

    const users = [];
    const skippedRows = [];

    rows.forEach((row, index) => {
      const getValue = (keys) => {
        for (let i = 0; i < keys.length; i += 1) {
          const key = keys[i];
          if (Object.prototype.hasOwnProperty.call(row, key)) {
            return String(row[key] || "").trim();
          }
        }
        return "";
      };

      const firstname = getValue(["Firstname", "FirstName", "First Name", "firstname", "first_name"]);
      const middlename = getValue(["Middlename", "MiddleName", "Middle Name", "middlename", "middle_name"]);
      const lastname = getValue(["Lastname", "LastName", "Last Name", "lastname", "last_name"]);
      const email = normalizeEmail(getValue(["Email", "email"]));
      const district = getValue(["District", "district"]);
      const school = getValue(["School", "school"]);

      if (!firstname || !lastname || !email || !district || !school) {
        skippedRows.push({ rowNumber: index + 2, reason: "Missing required fields." });
        return;
      }

      users.push({
        id: `preview-${index + 1}`,
        firstname,
        middlename,
        lastname,
        email,
        district,
        school,
        created_at: new Date().toISOString()
      });
    });

    return res.json({
      users,
      totalRows: rows.length,
      validRows: users.length,
      skippedRows
    });
  } catch (error) {
    return res.status(400).json({ message: "Failed to read Excel file.", detail: error.message });
  }
});

app.get("/api/admin/users", requireAdmin, async (req, res) => {
  const users = await db("users")
    .select("id", "email", "username", "firstname", "lastname", "middlename", "district", "school", "lrn", "account_type", "position", "approved", "role", "created_at", "updated_at")
    .orderBy("created_at", "asc");

  return res.json({ users });
});

app.get("/api/admin/approved-users", requireAdmin, async (req, res) => {
  const users = await db("users")
    .where({ approved: true })
    .select("id", "email", "firstname", "lastname", "middlename", "district", "school", "created_at", "updated_at")
    .orderBy("created_at", "asc");

  return res.json({ users });
});

app.get("/api/admin/learner-summary", requireSupervisorOrAdmin, async (req, res) => {
  try {
    const summaryAccount = String(req.session.role || "").toLowerCase() === "supervisor"
      ? await db("users").where({ id: req.session.userId }).first("id", "role", "district", "school")
      : { role: "admin" };
    const summaryRows = await scopeLearnerQuery(db("learners as l"), summaryAccount, "l.")
      .leftJoin("users as u", "l.user_id", "u.id")
      .select(
        "l.user_id",
        "u.firstname",
        "u.lastname",
        "u.middlename",
        "u.email",
        "l.district",
        "l.school"
      )
      .count({ learner_count: "l.id" })
      .max({ latest_created_at: "l.created_at" })
      .groupBy(
        "l.user_id",
        "u.firstname",
        "u.lastname",
        "u.middlename",
        "u.email",
        "l.district",
        "l.school"
      )
      .orderByRaw("CASE WHEN MAX(l.created_at) IS NULL THEN 1 ELSE 0 END ASC")
      .orderBy("latest_created_at", "desc")
      .orderBy("u.lastname", "asc")
      .orderBy("u.firstname", "asc")
      .orderBy("l.district", "asc")
      .orderBy("l.school", "asc");

    const totalRow = await scopeLearnerQuery(db("learners"), summaryAccount).count({ total: "id" }).first();
    const totalLearners = Number((totalRow && totalRow.total) || 0);

    const summary = summaryRows.map((row) => ({
      user_id: String(row.user_id || "").trim(),
      firstname: String(row.firstname || "").trim(),
      lastname: String(row.lastname || "").trim(),
      middlename: String(row.middlename || "").trim(),
      email: String(row.email || "").trim(),
      district: String(row.district || "N/A").trim() || "N/A",
      school: String(row.school || "N/A").trim() || "N/A",
      learner_count: Number(row.learner_count || 0),
      latest_created_at: row.latest_created_at || null
    }));

    return res.json({ summary, totalLearners, scope: summaryAccount && summaryAccount.role === "supervisor" ? "district" : "division" });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch learner summary.", detail: error.message });
  }
});

app.get("/api/admin/grade-level-summary", requireSupervisorOrAdmin, async (req, res) => {
  try {
    const account = String(req.session.role || "").toLowerCase() === "supervisor"
      ? await db("users").where({ id: req.session.userId }).first("id", "role", "district", "school")
      : { role: "admin" };
    const rows = await scopeLearnerQuery(db("learners as l"), account, "l.")
      .select("l.district", "l.school", "l.grade")
      .count({ learner_count: "l.id" })
      .groupBy("l.district", "l.school", "l.grade")
      .orderBy("l.district", "asc")
      .orderBy("l.school", "asc")
      .orderBy("l.grade", "asc");

    const summary = rows.map((row) => ({
      district: String(row.district || "N/A").trim() || "N/A",
      school: String(row.school || "N/A").trim() || "N/A",
      grade: String(row.grade || "N/A").trim() || "N/A",
      learner_count: Number(row.learner_count || 0)
    }));

    return res.json({ summary });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch grade-level summary.", detail: error.message });
  }
});

app.get("/api/admin/modality-summary", requireSupervisorOrAdmin, async (req, res) => {
  try {
    const selectedDistrict = String(req.query.district || "").trim();
    const selectedSchool = String(req.query.school || "").trim();

    let currentRole = "";
    let currentUserDistrict = "";
    if (req.session && req.session.userId) {
      currentRole = String(req.session.role || "").trim().toLowerCase();
      if (currentRole === "supervisor") {
        const supervisor = await db("users")
          .where({ id: req.session.userId })
          .first("district");
        currentUserDistrict = String((supervisor && supervisor.district) || "").trim() || "N/A";
      }
    }

    const query = db("learners as l")
      .select("l.district", "l.school", "l.modality")
      .count({ learner_count: "l.id" })
      .groupBy("l.district", "l.school", "l.modality");

    if (currentRole === "supervisor" && currentUserDistrict) {
      query.where("l.district", currentUserDistrict);
    } else if (selectedDistrict) {
      query.where("l.district", selectedDistrict);
    }

    if (selectedSchool) {
      query.where("l.school", selectedSchool);
    }

    const rows = await query
      .orderBy("l.district", "asc")
      .orderBy("l.school", "asc")
      .orderBy("l.modality", "asc");

    const summary = rows.map((row) => ({
      district: String(row.district || "N/A").trim() || "N/A",
      school: String(row.school || "N/A").trim() || "N/A",
      modality: String(row.modality || "N/A").trim() || "N/A",
      learner_count: Number(row.learner_count || 0)
    }));

    return res.json({ summary });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch modality summary.", detail: error.message });
  }
});

app.get("/api/admin/assessment-pie-summary", requireSupervisorOrAdmin, async (req, res) => {
  try {
    const metric = String(req.query.metric || "").trim().toLowerCase();
    const selectedSchool = String(req.query.school || "").trim();

    const metricColumnByKey = {
      performance: "coalesce(nullif(trim(l.fourth_quarter_verbal), ''), nullif(trim(l.third_quarter_verbal), ''), nullif(trim(l.second_quarter_verbal), ''), nullif(trim(l.first_grading_verbal), ''), 'N/A')",
      "phil-iri": "coalesce(nullif(trim(l.phil_iri_result), ''), 'N/A')",
      crla: "coalesce(nullif(trim(l.ellna_result), ''), 'N/A')",
      rma: "coalesce(nullif(trim(l.rma_result), ''), 'N/A')"
    };

    const categoryExpression = metricColumnByKey[metric];
    if (!categoryExpression) {
      return res.status(400).json({ message: "Invalid metric. Use performance, phil-iri, crla, or rma." });
    }

    let currentRole = "";
    let currentUserDistrict = "";
    if (req.session && req.session.userId) {
      currentRole = String(req.session.role || "").trim().toLowerCase();
      if (currentRole === "supervisor") {
        const supervisor = await db("users")
          .where({ id: req.session.userId })
          .first("district");
        currentUserDistrict = String((supervisor && supervisor.district) || "").trim() || "N/A";
      }
    }

    const query = db("learners as l")
      .select(db.raw(categoryExpression + " as category"))
      .count({ learner_count: "l.id" })
      .groupBy(db.raw(categoryExpression));

    if (currentRole === "supervisor" && currentUserDistrict) {
      query.where("l.district", currentUserDistrict);
    }

    if (selectedSchool) {
      query.where("l.school", selectedSchool);
    }

    const rows = await query.orderBy("category", "asc");
    const summary = rows.map((row) => ({
      label: String(row.category || "N/A").trim() || "N/A",
      total: Number(row.learner_count || 0)
    }));

    return res.json({ summary });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch assessment pie summary.", detail: error.message });
  }
});

app.get("/api/admin/export/adm-percentage-graph", requireSupervisorOrAdmin, async (req, res) => {
  try {
    const selectedDistrict = String(req.query.district || "").trim();

    let currentRole = "";
    let currentUserDistrict = "";
    if (req.session && req.session.userId) {
      currentRole = String(req.session.role || "").trim().toLowerCase();
      if (currentRole === "supervisor") {
        const currentUser = await db("users").where({ id: req.session.userId }).first("district");
        currentUserDistrict = String((currentUser || {}).district || "").trim();
      }
    }

    const summaryRows = await db("learners as l")
      .select("l.district", "l.school", "l.grade")
      .count({ learner_count: "l.id" })
      .groupBy("l.district", "l.school", "l.grade")
      .orderBy("l.district", "asc")
      .orderBy("l.school", "asc")
      .orderBy("l.grade", "asc");

    const scopedRows = currentRole === "supervisor"
      ? summaryRows.filter((row) => (String(row.district || "N/A").trim() || "N/A") === (currentUserDistrict || "N/A"))
      : summaryRows;

    const filteredRows = selectedDistrict
      ? scopedRows.filter((row) => {
        const district = String(row.district || "N/A").trim() || "N/A";
        return district === selectedDistrict;
      })
      : scopedRows;

    const exportRows = filteredRows.map((row) => ({
      District: String(row.district || "N/A").trim() || "N/A",
      School: String(row.school || "N/A").trim() || "N/A",
      GradeLevel: String(row.grade || "N/A").trim() || "N/A",
      Total: Number(row.learner_count || 0)
    }));

    const fileBuffer = await createTemplatedExcelBuffer({
      title: "ADM Percentage Graph Report",
      sheetName: "ADM Percentage Graph",
      rows: exportRows,
      emptyRow: { District: "", School: "", GradeLevel: "", Total: 0 }
    });

    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    res.setHeader("Content-Disposition", `attachment; filename="adm-percentage-report-${Date.now()}.docx"`);
    return res.send(fileBuffer);
  } catch (error) {
    return res.status(500).json({ message: "Failed to export ADM percentage graph.", detail: error.message });
  }
});

app.get("/api/admin/export/grade-level-graph", requireSupervisorOrAdmin, async (req, res) => {
  try {
    const selectedSchool = String(req.query.school || "").trim();

    let currentRole = "";
    let currentUserDistrict = "";
    if (req.session && req.session.userId) {
      currentRole = String(req.session.role || "").trim().toLowerCase();
      if (currentRole === "supervisor") {
        const currentUser = await db("users").where({ id: req.session.userId }).first("district");
        currentUserDistrict = String((currentUser || {}).district || "").trim();
      }
    }

    const summaryRows = await db("learners as l")
      .select("l.district", "l.school", "l.grade")
      .count({ learner_count: "l.id" })
      .groupBy("l.district", "l.school", "l.grade")
      .orderBy("l.district", "asc")
      .orderBy("l.school", "asc")
      .orderBy("l.grade", "asc");

    const scopedRows = currentRole === "supervisor"
      ? summaryRows.filter((row) => (String(row.district || "N/A").trim() || "N/A") === (currentUserDistrict || "N/A"))
      : summaryRows;

    const gradeMap = new Map();
    scopedRows.forEach((row) => {
      const school = String(row.school || "N/A").trim() || "N/A";
      if (selectedSchool && school !== selectedSchool) {
        return;
      }
      const grade = String(row.grade || "N/A").trim() || "N/A";
      const count = Number(row.learner_count || 0);
      gradeMap.set(grade, (gradeMap.get(grade) || 0) + count);
    });

    const exportRows = Array.from(gradeMap.entries())
      .map((entry) => ({ Grade: entry[0], Learners: entry[1] }))
      .sort((a, b) => String(a.Grade).localeCompare(String(b.Grade)));

    const fileBuffer = await createTemplatedExcelBuffer({
      title: "Grade Level Graph Report",
      sheetName: "Grade Level Graph",
      rows: exportRows,
      emptyRow: { Grade: "", Learners: 0 }
    });

    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    res.setHeader("Content-Disposition", `attachment; filename="grade-level-report-${Date.now()}.docx"`);
    return res.send(fileBuffer);
  } catch (error) {
    return res.status(500).json({ message: "Failed to export grade-level graph.", detail: error.message });
  }
});

app.get("/api/admin/export/graph-report", requireSupervisorOrAdmin, async (req, res) => {
  try {
    const graphType = String(req.query.graphType || "").trim().toLowerCase();
    const districtFilter = String(req.query.district || "").trim();
    const schoolFilter = String(req.query.school || "").trim();

    let currentRole = "";
    let currentUserDistrict = "";
    if (req.session && req.session.userId) {
      currentRole = String(req.session.role || "").trim().toLowerCase();
      if (currentRole === "supervisor") {
        const currentUser = await db("users").where({ id: req.session.userId }).first("district");
        currentUserDistrict = String((currentUser || {}).district || "").trim();
      }
    }

    if (graphType === "adm-percentage") {
      const rows = await db("learners as l")
        .select("l.district", "l.school", "l.grade")
        .count({ learner_count: "l.id" })
        .groupBy("l.district", "l.school", "l.grade")
        .orderBy("l.district", "asc")
        .orderBy("l.school", "asc")
        .orderBy("l.grade", "asc");

      const scopedRows = currentRole === "supervisor"
        ? rows.filter((row) => (String(row.district || "N/A").trim() || "N/A") === (currentUserDistrict || "N/A"))
        : rows;

      const filteredRows = scopedRows.filter((row) => {
        const district = String(row.district || "N/A").trim() || "N/A";
        if (districtFilter && district !== districtFilter) return false;
        return true;
      });

      const map = new Map();
      filteredRows.forEach((row) => {
        const district = String(row.district || "N/A").trim() || "N/A";
        const school = String(row.school || "N/A").trim() || "N/A";
        const count = Number(row.learner_count || 0);
        const label = districtFilter ? school : district;
        map.set(label, (map.get(label) || 0) + count);
      });

      const summaryRows = Array.from(map.entries()).map((entry) => ({ label: entry[0], total: entry[1] }));
      const totalAll = summaryRows.reduce((sum, row) => sum + Number(row.total || 0), 0) || 1;
      const exportRows = summaryRows.map((row) => ({
        [districtFilter ? "School" : "District"]: row.label,
        Total: Number(row.total || 0),
        Percentage: `${((Number(row.total || 0) / totalAll) * 100).toFixed(2)}%`
      }));

      const fileBuffer = await createTemplatedExcelBuffer({
        title: "ADM Percentage Graph Report",
        sheetName: "ADM Percentage Graph",
        rows: exportRows,
        emptyRow: { District: "", School: "", Total: 0, Percentage: "" }
      });

      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      res.setHeader("Content-Disposition", `attachment; filename="adm-percentage-report-${Date.now()}.docx"`);
      return res.send(fileBuffer);
    }

    if (graphType === "grade-level") {
      const rows = await db("learners as l")
        .select("l.district", "l.school", "l.grade")
        .count({ learner_count: "l.id" })
        .groupBy("l.district", "l.school", "l.grade")
        .orderBy("l.district", "asc")
        .orderBy("l.school", "asc")
        .orderBy("l.grade", "asc");

      const scopedRows = currentRole === "supervisor"
        ? rows.filter((row) => (String(row.district || "N/A").trim() || "N/A") === (currentUserDistrict || "N/A"))
        : rows;

      const filteredRows = scopedRows.filter((row) => {
        const district = String(row.district || "N/A").trim() || "N/A";
        const school = String(row.school || "N/A").trim() || "N/A";
        if (districtFilter && district !== districtFilter) return false;
        if (schoolFilter && school !== schoolFilter) return false;
        return true;
      });

      const map = new Map();
      filteredRows.forEach((row) => {
        const grade = String(row.grade || "N/A").trim() || "N/A";
        const count = Number(row.learner_count || 0);
        map.set(grade, (map.get(grade) || 0) + count);
      });

      const summaryRows = Array.from(map.entries()).map((entry) => ({ label: entry[0], total: entry[1] }));
      const totalAll = summaryRows.reduce((sum, row) => sum + Number(row.total || 0), 0) || 1;
      const exportRows = summaryRows.map((row) => ({
        GradeLevel: row.label,
        Total: Number(row.total || 0),
        Percentage: `${((Number(row.total || 0) / totalAll) * 100).toFixed(2)}%`
      }));

      const fileBuffer = await createTemplatedExcelBuffer({
        title: "Grade Level Graph Report",
        sheetName: "Grade Level Graph",
        rows: exportRows,
        emptyRow: { GradeLevel: "", Total: 0, Percentage: "" }
      });

      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      res.setHeader("Content-Disposition", `attachment; filename="grade-level-report-${Date.now()}.docx"`);
      return res.send(fileBuffer);
    }

    if (graphType === "modality") {
      const rows = await db("learners as l")
        .select("l.district", "l.school", "l.modality")
        .count({ learner_count: "l.id" })
        .groupBy("l.district", "l.school", "l.modality")
        .orderBy("l.district", "asc")
        .orderBy("l.school", "asc")
        .orderBy("l.modality", "asc");

      const scopedRows = currentRole === "supervisor"
        ? rows.filter((row) => (String(row.district || "N/A").trim() || "N/A") === (currentUserDistrict || "N/A"))
        : rows;

      const filteredRows = scopedRows.filter((row) => {
        const district = String(row.district || "N/A").trim() || "N/A";
        const school = String(row.school || "N/A").trim() || "N/A";
        if (districtFilter && district !== districtFilter) return false;
        if (schoolFilter && school !== schoolFilter) return false;
        return true;
      });

      const map = new Map();
      filteredRows.forEach((row) => {
        const modality = String(row.modality || "N/A").trim() || "N/A";
        const count = Number(row.learner_count || 0);
        map.set(modality, (map.get(modality) || 0) + count);
      });

      const summaryRows = Array.from(map.entries()).map((entry) => ({ label: entry[0], total: entry[1] }));
      const totalAll = summaryRows.reduce((sum, row) => sum + Number(row.total || 0), 0) || 1;
      const exportRows = summaryRows.map((row) => ({
        Modality: row.label,
        Total: Number(row.total || 0),
        Percentage: `${((Number(row.total || 0) / totalAll) * 100).toFixed(2)}%`
      }));

      const fileBuffer = await createTemplatedExcelBuffer({
        title: "Learning Modality Graph Report",
        sheetName: "Modality Graph",
        rows: exportRows,
        emptyRow: { Modality: "", Total: 0, Percentage: "" }
      });

      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      res.setHeader("Content-Disposition", `attachment; filename="learning-modality-report-${Date.now()}.docx"`);
      return res.send(fileBuffer);
    }

    return res.status(400).json({ message: "Invalid graphType. Use adm-percentage, grade-level, or modality." });
  } catch (error) {
    return res.status(500).json({ message: "Failed to export graph report.", detail: error.message });
  }
});

app.get("/api/admin/adm-reports", requireReportAccess, async (req, res) => {
  try {
    const role = String((req.reportUser || {}).role || "").trim().toLowerCase();
    const district = String((req.reportUser || {}).district || "").trim();
    const school = String((req.reportUser || {}).school || "").trim();
    const applyScope = (query) => {
      if (role === "supervisor") return query.where("district", district);
      if (role === "principal") return query.where("district", district).andWhere("school", school);
      return query;
    };
    const [groupedRows, totalRow, districtRow, schoolRow] = await Promise.all([
      applyScope(db("learners"))
        .select("district", "modality")
        .count({ learner_count: "id" })
        .groupBy("district", "modality")
        .orderBy("district", "asc")
        .orderBy("modality", "asc"),
      applyScope(db("learners")).count({ total: "id" }).first(),
      applyScope(db("learners")).countDistinct({ total: "district" }).first(),
      applyScope(db("learners")).countDistinct({ total: "school" }).first()
    ]);

    const breakdown = groupedRows.map((row) => ({
      district: String(row.district || "Not specified").trim() || "Not specified",
      flexible_learning_option: String(row.modality || "Not specified").trim() || "Not specified",
      student_count: Number(row.learner_count || 0)
    }));
    const programs = Array.from(new Set(breakdown.map((row) => row.flexible_learning_option))).sort((a, b) => a.localeCompare(b));
    const districtTotals = new Map();
    breakdown.forEach((row) => districtTotals.set(row.district, (districtTotals.get(row.district) || 0) + row.student_count));
    const districts = Array.from(districtTotals, ([district, student_count]) => ({ district, student_count }))
      .sort((a, b) => b.student_count - a.student_count || a.district.localeCompare(b.district));

    return res.json({
      generated_at: new Date().toISOString(),
      scope: role === "admin" ? "division" : role === "supervisor" ? "district" : "school",
      scope_label: role === "admin" ? "Division of Cebu Province" : role === "supervisor" ? district : school,
      total_adm_students: Number((totalRow && totalRow.total) || 0),
      total_districts: Number((districtRow && districtRow.total) || 0),
      total_schools: Number((schoolRow && schoolRow.total) || 0),
      programs,
      districts,
      breakdown
    });
  } catch (error) {
    return res.status(500).json({ message: "Failed to prepare ADM reports.", detail: error.message });
  }
});

app.post("/api/admin/export/custom-report", requireSupervisorOrAdmin, async (req, res) => {
  try {
    const title = String((req.body || {}).title || "Project i-Track Report").trim().slice(0, 120);
    const sourceRows = Array.isArray((req.body || {}).rows) ? req.body.rows.slice(0, 5000) : [];
    const rows = sourceRows.filter((row) => row && typeof row === "object" && !Array.isArray(row)).map((row) => {
      const normalized = {};
      Object.keys(row).slice(0, 40).forEach((key) => {
        const safeKey = String(key || "Field").trim().slice(0, 80) || "Field";
        const value = row[key];
        normalized[safeKey] = value == null ? "" : (typeof value === "object" ? JSON.stringify(value) : String(value));
      });
      return normalized;
    });
    const fileBuffer = await createTemplatedDocxBuffer({ title, rows, emptyRow: {} });
    const fileName = String(title || "project-itrack-report").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70) || "project-itrack-report";
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}-${Date.now()}.docx"`);
    return res.send(fileBuffer);
  } catch (error) {
    return res.status(500).json({ message: "Failed to generate Project i-Track report.", detail: error.message });
  }
});

app.post("/api/admin/approve-user", requireAdmin, async (req, res) => {
  const userId = String((req.body || {}).userId || "").trim();
  if (!userId) {
    return res.status(400).json({ message: "userId is required." });
  }

  const updated = await db("users")
    .where({ id: userId })
    .update({ approved: true, updated_at: new Date().toISOString() });

  if (!updated) {
    return res.status(404).json({ message: "User not found." });
  }

  return res.json({ message: "User account approved." });
});

app.post("/api/admin/reject-user", requireAdmin, async (req, res) => {
  const userId = String((req.body || {}).userId || "").trim();
  if (!userId) {
    return res.status(400).json({ message: "userId is required." });
  }

  const deleted = await db("users").where({ id: userId, approved: false }).del();
  if (!deleted) {
    return res.status(404).json({ message: "Pending user not found." });
  }

  return res.json({ message: "User account rejected." });
});

app.post("/api/admin/reset-user-password", requireAdmin, async (req, res) => {
  try {
    const userId = String((req.body || {}).userId || "").trim();
    const newPassword = String((req.body || {}).newPassword || "");
    const confirmPassword = String((req.body || {}).confirmPassword || "");

    if (!userId) {
      return res.status(400).json({ message: "userId is required." });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ message: "New password and confirmation do not match." });
    }
    if (!isStrongPassword(newPassword)) {
      return res.status(400).json({ message: "New password must have 8+ characters with uppercase, lowercase, number, and special character." });
    }

    const targetUser = await db("users").where({ id: userId, approved: true }).first("id", "email");
    if (!targetUser) {
      return res.status(404).json({ message: "Approved user not found." });
    }

    await db("users")
      .where({ id: userId })
      .update({
        password_hash: await bcrypt.hash(newPassword, PASSWORD_HASH_ROUNDS),
        active_session_id: null,
        failed_login_count: 0,
        lockout_until: null,
        updated_at: new Date().toISOString()
      });

    return res.json({ message: "Password reset successfully. The user must sign in again with the new password." });
  } catch (error) {
    return res.status(500).json({ message: "Failed to reset user password.", detail: error.message });
  }
});

app.delete("/api/admin/delete-user", requireAdmin, async (req, res) => {
  const userId = String((req.body || {}).userId || "").trim();
  if (!userId) {
    return res.status(400).json({ message: "userId is required." });
  }

  if (userId === String(req.session.userId || "").trim()) {
    return res.status(400).json({ message: "You cannot delete your own account." });
  }

  const targetUser = await db("users").where({ id: userId }).first();
  if (!targetUser) {
    return res.status(404).json({ message: "User not found." });
  }

  if (normalizeEmail(targetUser.email) === ADMIN_EMAIL) {
    return res.status(400).json({ message: "Default admin account cannot be deleted." });
  }

  await db.transaction(async (trx) => {
    await trx("learners").where({ user_id: userId }).del();
    await trx("users").where({ id: userId }).del();
  });

  return res.json({ message: "User account deleted." });
});

app.put("/api/admin/set-user-role", requireAdmin, async (req, res) => {
  const userId = String((req.body || {}).userId || "").trim();
  const role = String((req.body || {}).role || "").trim().toLowerCase();
  const validRoles = ["admin", "supervisor", "principal", "teacher", "student"];

  if (!userId || !validRoles.includes(role)) {
    return res.status(400).json({ message: "Invalid userId or role." });
  }

  const updated = await db("users")
    .where({ id: userId })
    .update({ role, updated_at: new Date().toISOString() });

  if (!updated) {
    return res.status(404).json({ message: "User not found." });
  }

  return res.json({ message: "Role updated successfully." });
});

async function requireLogin(req, res, next) {
  try {
	const sessionUser = await hasActiveAccountSession(req);
	if (!sessionUser) return res.status(401).json({ message: "Session expired or this account was signed in on another device." });
	req.session.role = String(sessionUser.role || "").trim().toLowerCase();
	return next();
  } catch (error) {
	return res.status(500).json({ message: "Unable to validate account session.", detail: error.message });
  }
}

async function requireTeacher(req, res, next) {
  try {
	const sessionUser = await hasActiveAccountSession(req);
	if (!sessionUser) return res.status(401).json({ message: "Session expired or this account was signed in on another device." });
	const role = String(sessionUser.role || "").trim().toLowerCase();
	if (role !== "teacher" && role !== "admin") return res.status(403).json({ message: "Teacher or administrator account access only." });
	req.session.role = role;
	return next();
  } catch (error) {
	return res.status(500).json({ message: "Unable to validate teacher or administrator session.", detail: error.message });
  }
}

async function requireTeacherOrPrincipal(req, res, next) {
  try {
    const sessionUser = await hasActiveAccountSession(req);
    if (!sessionUser) return res.status(401).json({ message: "Session expired or this account was signed in on another device." });
    const role = String(sessionUser.role || "").trim().toLowerCase();
    if (!["teacher", "principal", "admin"].includes(role)) return res.status(403).json({ message: "School staff account access only." });
    req.session.role = role;
    req.schoolStaffUser = sessionUser;
    return next();
  } catch (error) {
    return res.status(500).json({ message: "Unable to validate school staff access.", detail: error.message });
  }
}

async function requireStudentMonitoringAccess(req, res, next) {
  try {
    const sessionUser = await hasActiveAccountSession(req);
    if (!sessionUser) return res.status(401).json({ message: "Session expired or this account was signed in on another device." });
    const role = String(sessionUser.role || "").trim().toLowerCase();
    if (!["teacher", "principal", "supervisor", "admin"].includes(role)) return res.status(403).json({ message: "Student monitoring access only." });
    req.session.role = role;
    req.schoolStaffUser = sessionUser;
    return next();
  } catch (error) {
    return res.status(500).json({ message: "Unable to validate student monitoring access.", detail: error.message });
  }
}

function getStatusLabel(status) {
  const normalizedStatus = String(status || "pending").trim().toLowerCase() || "pending";
  const statusLabels = {
    approved: "Approved",
    rejected: "Rejected",
    revise: "Disapproved",
    disapproved: "Disapproved"
  };

  return statusLabels[normalizedStatus] || (normalizedStatus.charAt(0).toUpperCase() + normalizedStatus.slice(1));
}

app.get("/api/learners/approved-flp", requireTeacherOrPrincipal, async (req, res) => {
  try {
    const requests = await approvedFlpQuery(db, req.schoolStaffUser)
      .select("ar.id", "ar.learner_name", "ar.district", "ar.school", "ar.reviewed_at", "ar.requestor_name", "ar.school_year")
      .orderBy("ar.reviewed_at", "desc").orderBy("ar.id", "desc");
    let learnersQuery = db("learners").select("approved_flp_request_id", "firstname", "middlename", "family_name", "district", "school");
    if (String(req.schoolStaffUser.role).toLowerCase() !== "admin") learnersQuery = learnersQuery.where({ district: req.schoolStaffUser.district || "", school: req.schoolStaffUser.school || "" });
    const learners = await learnersQuery;
    const options = requests.map((request) => ({
      ...request,
      already_enrolled: learners.some((learner) => learner.approved_flp_request_id === request.id || matchesApprovedLearner(request, learner, normalizeLearnerNameKey))
    }));
    res.setHeader("Cache-Control", "private, no-store");
    const visibleOptions = String(req.schoolStaffUser.role || "").toLowerCase() === "admin"
      ? options : options.filter((request) => !request.already_enrolled);
    return res.json({ requests: mergeApprovedFlpOptions(visibleOptions) });
  } catch (error) {
    return res.status(500).json({ message: "Unable to load approved FLP learners." });
  }
});

app.post("/api/learners", requireTeacherOrPrincipal, async (req, res) => {
  try {
    const {
      learner_code,
	  student_username,
	  student_password,
	  student_confirm_password,
      family_name,
      firstname,
      middlename,
      grade,
      district,
      school,
      modality,
      type_of_instruction,
      date_started,
      first_grading_grade,
      first_grading_verbal,
      first_grading_interpretation,
      second_quarter_grade,
      second_quarter_verbal,
      second_quarter_interpretation,
      third_quarter_grade,
      third_quarter_verbal,
      third_quarter_interpretation,
      intervention,
      phil_iri_result,
      rma_result,
      ellna_result,
      utilization_learning_gadgets
    } = req.body || {};

    const normalizedLrn = String(learner_code || "").trim();
    const normalizedStudentUsername = String(student_username || "").trim();
    if (!/^\d{12}$/.test(normalizedLrn)) {
      return res.status(400).json({ message: "Learner LRN must be exactly 12 digits." });
    }
	if (normalizedStudentUsername !== normalizedLrn) {
	  return res.status(400).json({ message: "Student username must be the learner's 12-digit LRN." });
	}
	if (String(student_password || "") !== String(student_confirm_password || "")) {
	  return res.status(400).json({ message: "Student password and confirmation do not match." });
	}
	if (!isStrongPassword(student_password)) {
	  return res.status(400).json({ message: "Student password must have 8+ characters with uppercase, lowercase, number, and special character." });
	}
	if (!String(family_name || "").trim() || !String(firstname || "").trim() || !String(grade || "").trim() || !String(district || "").trim() || !String(school || "").trim()) {
	  return res.status(400).json({ message: "LRN, learner name, grade, district, and school are required." });
	}
	if (String(req.session.role || "").toLowerCase() === "principal" && (String(district).trim() !== String(req.schoolStaffUser.district || "").trim() || String(school).trim() !== String(req.schoolStaffUser.school || "").trim())) {
	  return res.status(403).json({ message: "School principals can add learner records only for their assigned school." });
	}

	const approvedFlpId = String((req.body || {}).approved_flp_request_id || "").trim();
	let approvalQuery = approvedFlpQuery(db, req.schoolStaffUser);
	if (approvedFlpId) approvalQuery = approvalQuery.where("ar.id", approvedFlpId);
	const approvedAdmRequest = approvedFlpId
	  ? await approvalQuery.first("ar.id", "ar.learner_name", "ar.district", "ar.school")
	  : (await approvalQuery.select("ar.id", "ar.learner_name", "ar.district", "ar.school")).find((request) => matchesApprovedLearner(request, req.body));
	if (!approvedAdmRequest) {
	  return res.status(409).json({
		code: "ADM_APPROVAL_REQUIRED",
		message: "No approved FLP request is available for this learner in your assigned school and district. Ask the principal to submit the FLP Request Form and wait for approval."
	  });
	}
	if (!matchesApprovedLearner(approvedAdmRequest, req.body, normalizeLearnerNameKey)) {
	  const fields = approvedMatchIssues(approvedAdmRequest, req.body);
	  return res.status(409).json({
	    code: "ADM_APPROVAL_MISMATCH", mismatched_fields: fields,
	    message: "An approved FLP request was found. Please check the " + fields.join(" and ") + ". Approved learner: " + approvedAdmRequest.learner_name + "; school: " + approvedAdmRequest.school + "; district: " + approvedAdmRequest.district + "."
	  });
	}
	const enrolled = await db("learners").where({ district: approvedAdmRequest.district, school: approvedAdmRequest.school }).select("approved_flp_request_id", "firstname", "middlename", "family_name", "district", "school");
	if (enrolled.some((learner) => learner.approved_flp_request_id === approvedAdmRequest.id || matchesApprovedLearner(approvedAdmRequest, learner, normalizeLearnerNameKey))) {
	  return res.status(409).json({ message: "This approved FLP learner has already been enrolled. Refresh the approved learner list." });
	}

	const existingStudentAccount = await db("users")
	  .whereRaw("LOWER(username) = ?", [normalizedStudentUsername.toLowerCase()])
	  .orWhere({ lrn: normalizedLrn })
	  .first();
	if (existingStudentAccount) {
	  return res.status(409).json({ message: "A student account already exists for this LRN." });
	}
	const existingLearner = await db("learners").where({ learner_code: normalizedLrn }).first();
	if (existingLearner) {
	  return res.status(409).json({ message: "A learner record already exists for this LRN." });
	}

    const nowIso = new Date().toISOString();
	const studentUserId = crypto.randomUUID();
	const learnerId = crypto.randomUUID();
	const studentEmail = `${normalizedLrn}@student.itrack.local`;
	const adviser = await db("users").where({ id: req.session.userId }).first();
	const adviserName = [adviser && adviser.firstname, adviser && adviser.middlename, adviser && adviser.lastname].filter(Boolean).join(" ").trim() || "Assigned Teacher";
	const passwordHash = await bcrypt.hash(String(student_password), 12);
	await db.transaction(async (trx) => {
	  await trx("users").insert({
		id: studentUserId,
		email: studentEmail,
		password_hash: passwordHash,
		firstname: String(firstname).trim(),
		lastname: String(family_name).trim(),
		middlename: String(middlename || "").trim(),
		district: String(district).trim(),
		school: String(school).trim(),
		account_type: "student",
		username: normalizedStudentUsername,
		lrn: normalizedLrn,
		school_id: null,
		role: "student",
		verified: true,
		approved: true,
		verification_token_hash: null,
		verification_token_expires_at: null,
		verification_email_sent_at: null,
		resend_window_started_at: null,
		resend_count: 0,
		failed_login_count: 0,
		lockout_until: null,
		created_at: nowIso,
		updated_at: nowIso
	  });
	  await trx("learners").insert({
		id: learnerId,
		approved_flp_request_id: approvedAdmRequest.id,
		school_year: getActiveSchoolYear(date_started || nowIso),
		user_id: req.session.userId,
		adviser_user_id: req.session.userId,
		teacher_adviser: adviserName,
		learner_code: normalizedLrn,
		family_name: String(family_name).trim(),
		firstname: String(firstname).trim(),
		middlename: String(middlename || "").trim(),
		grade: String(grade || "").trim(),
		district: String(district || "").trim(),
		school: String(school || "").trim(),
		modality: String(modality || "").trim(),
		type_of_instruction: String(type_of_instruction || "").trim(),
		date_started: String(date_started || "").trim(),
		first_grading_grade: first_grading_grade != null ? parseInt(first_grading_grade, 10) || null : null,
		first_grading_verbal: String(first_grading_verbal || "").trim(),
		first_grading_interpretation: String(first_grading_interpretation || "").trim(),
		second_quarter_grade: second_quarter_grade != null ? parseInt(second_quarter_grade, 10) || null : null,
		second_quarter_verbal: String(second_quarter_verbal || "").trim(),
		second_quarter_interpretation: String(second_quarter_interpretation || "").trim(),
		third_quarter_grade: third_quarter_grade != null ? parseInt(third_quarter_grade, 10) || null : null,
		third_quarter_verbal: String(third_quarter_verbal || "").trim(),
		third_quarter_interpretation: String(third_quarter_interpretation || "").trim(),
		intervention: String(intervention || "").trim(),
		phil_iri_result: String(phil_iri_result || "").trim(),
		rma_result: String(rma_result || "").trim(),
		ellna_result: String(ellna_result || "").trim(),
		utilization_learning_gadgets: String(utilization_learning_gadgets || "").trim(),
		created_at: nowIso,
		updated_at: nowIso
	  });
	});

    return res.status(201).json({ message: "Learner record and approved student account created.", username: normalizedStudentUsername, account_type: "student" });
  } catch (error) {
    return res.status(500).json({ message: formatDatabaseError(error, "Failed to save learner record."), detail: error.message });
  }
});

app.put("/api/learners/:id", requireLogin, async (req, res) => {
  try {
    const learnerId = String(req.params.id || "").trim();
    const account = await db("users").where({ id: req.session.userId }).first("id", "role", "district", "school");
    if (!["teacher", "principal", "admin"].includes(String((account || {}).role || "").toLowerCase())) return res.status(403).json({ message: "This account cannot edit learner records." });
    const isPrincipal = String((account || {}).role || "").toLowerCase() === "principal";
    let existingQuery = db("learners").where({ id: learnerId });
    if (isPrincipal) existingQuery = existingQuery.andWhere({ district: account.district, school: account.school });
    else existingQuery = existingQuery.andWhere({ user_id: req.session.userId });
    existingQuery = scopeLearnerQuery(existingQuery, account);
    const existing = await existingQuery.first();
    if (!existing) {
      return res.status(404).json({ message: "Learner record not found." });
    }

    const {
      learner_code, family_name, firstname, middlename, grade, district, school,
      modality, type_of_instruction,
      date_started, first_grading_grade, first_grading_verbal, first_grading_interpretation,
      second_quarter_grade,
      second_quarter_verbal, second_quarter_interpretation,
      third_quarter_grade,
      third_quarter_verbal, third_quarter_interpretation,
      intervention,
      phil_iri_result, rma_result, ellna_result,
      utilization_learning_gadgets
    } = req.body || {};

    if (existing.approved_flp_request_id) {
      const approval = await db("adm_requests").where({ id: existing.approved_flp_request_id, status: "approved" }).first("learner_name", "district", "school");
      if (!matchesApprovedLearner(approval, req.body, normalizeLearnerNameKey)) {
        return res.status(409).json({ message: "The learner name, school and district must remain consistent with the linked approved FLP request." });
      }
    }

    if (learner_code && !/^\d{12}$/.test(String(learner_code).trim())) {
      return res.status(400).json({ message: "Learner LRN must be exactly 12 digits." });
    }
	if (String(learner_code || "").trim() !== String(existing.learner_code || "").trim()) {
	  return res.status(400).json({ message: "LRN cannot be changed because it is linked to the student's login account." });
	}
	if (isPrincipal && (String(district || "").trim() !== String(account.district || "").trim() || String(school || "").trim() !== String(account.school || "").trim())) {
	  return res.status(403).json({ message: "School principals can update learner records only within their assigned school." });
	}

    await db("learners").where({ id: learnerId }).update({
      learner_code: String(learner_code).trim(),
      family_name: String(family_name || "").trim(),
      firstname: String(firstname || "").trim(),
      middlename: String(middlename || "").trim(),
      grade: String(grade || "").trim(),
      district: String(district || "").trim(),
      school: String(school || "").trim(),
      modality: String(modality || "").trim(),
      type_of_instruction: String(type_of_instruction || "").trim(),
      date_started: String(date_started || "").trim(),
      first_grading_grade: first_grading_grade != null && String(first_grading_grade).trim() !== "" ? parseInt(first_grading_grade, 10) || null : null,
      first_grading_verbal: String(first_grading_verbal || "").trim(),
      first_grading_interpretation: String(first_grading_interpretation || "").trim(),
      second_quarter_grade: second_quarter_grade != null && String(second_quarter_grade).trim() !== "" ? parseInt(second_quarter_grade, 10) || null : null,
      second_quarter_verbal: String(second_quarter_verbal || "").trim(),
      second_quarter_interpretation: String(second_quarter_interpretation || "").trim(),
      third_quarter_grade: third_quarter_grade != null && String(third_quarter_grade).trim() !== "" ? parseInt(third_quarter_grade, 10) || null : null,
      third_quarter_verbal: String(third_quarter_verbal || "").trim(),
      third_quarter_interpretation: String(third_quarter_interpretation || "").trim(),
      intervention: String(intervention || "").trim(),
      phil_iri_result: String(phil_iri_result || "").trim(),
      rma_result: String(rma_result || "").trim(),
      ellna_result: String(ellna_result || "").trim(),
      utilization_learning_gadgets: String(utilization_learning_gadgets || "").trim(),
      updated_at: new Date().toISOString()
    });

    return res.json({ message: "Learner record updated." });
  } catch (error) {
    return res.status(500).json({ message: formatDatabaseError(error, "Failed to update learner record."), detail: error.message });
  }
});

app.get("/api/learners", requireLogin, async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first("id", "role", "district", "school");
    const query = scopeLearnerQuery(db("learners"), user);
    const learners = await query
      .select("*")
      .orderBy("created_at", "desc");
    return res.json({ learners });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch learner records.", detail: error.message });
  }
});

app.get("/api/learners/export", requireLogin, async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first("id", "role", "district", "school");
    const query = scopeLearnerQuery(db("learners"), user);
    const learners = await query
      .select("*")
      .orderBy("created_at", "desc");

    const rows = learners.map((item) => ({
      LRN: String(item.learner_code || "").trim(),
      FamilyName: String(item.family_name || "").trim(),
      FirstName: String(item.firstname || "").trim(),
      MiddleName: String(item.middlename || "").trim(),
      Grade: String(item.grade || "").trim(),
      District: String(item.district || "").trim(),
      School: String(item.school || "").trim(),
      TeacherAdviser: String(item.teacher_adviser || "").trim(),
      Modality: String(item.modality || "").trim(),
      TypeOfInstruction: String(item.type_of_instruction || "").trim(),
      DateStarted: String(item.date_started || "").trim(),
      FirstSemesterGrade: item.first_grading_grade == null ? "" : Number(item.first_grading_grade),
      SecondSemesterGrade: item.second_quarter_grade == null ? "" : Number(item.second_quarter_grade),
      ThirdSemesterGrade: item.third_quarter_grade == null ? "" : Number(item.third_quarter_grade),
      Intervention: String(item.intervention || "").trim(),
      PhilIriResult: String(item.phil_iri_result || "").trim(),
      RmaResult: String(item.rma_result || "").trim(),
      CrlaResult: String(item.ellna_result || "").trim(),
      LearningGadgets: String(item.utilization_learning_gadgets || "").trim(),
      CreatedAt: String(item.created_at || "").trim()
    }));

    const fileBuffer = await createTemplatedExcelBuffer({
      title: "Learner Records",
      sheetName: "Learner Records",
      rows,
      emptyRow: { LRN: "", FamilyName: "", FirstName: "", Grade: "", District: "", School: "" }
    });

    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    res.setHeader("Content-Disposition", `attachment; filename="learner-records-${Date.now()}.docx"`);
    return res.send(fileBuffer);
  } catch (error) {
    return res.status(500).json({ message: "Failed to export learner records.", detail: error.message });
  }
});

app.get("/api/adm-requests", requireTeacherOrPrincipal, async (req, res) => {
  try {
    const requests = await db("adm_requests")
      .where({ requestor_user_id: req.session.userId })
      .select(
        "id",
        "request_date",
        "district",
        "school",
        "learner_name",
        "adm_focal",
        "reason_for_adm",
        "duration_from",
        "duration_to",
        "requestor_name",
        "psds_endorsement_path",
        "secondary_document_path",
        "approval_pdf_path",
        "status",
        "review_note",
        "reviewed_by",
        "reviewed_at",
        "created_at",
        "updated_at"
      )
      .orderBy("created_at", "desc");

    return res.json({ requests });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch ADM requests.", detail: error.message });
  }
});

app.get("/api/adm-requests/:id/documents/:kind", requireTeacherOrPrincipal, async (req, res) => {
  try {
    const kind = String(req.params.kind || "").toLowerCase();
    if (!["psds", "secondary"].includes(kind)) return res.status(400).json({ message: "Unknown document type." });
    const row = await db("adm_requests")
      .where({ id: String(req.params.id || ""), requestor_user_id: req.session.userId })
      .first("psds_endorsement_path", "psds_endorsement_original_name", "psds_endorsement_mime_type", "psds_endorsement_data", "secondary_document_path", "secondary_document_original_name", "secondary_document_mime_type", "secondary_document_data");
    if (!row) return res.status(404).json({ message: "ADM request not found." });
    return sendApprovalDocument(res, row, kind === "psds"
      ? { path: "psds_endorsement_path", name: "psds_endorsement_original_name", mime: "psds_endorsement_mime_type", data: "psds_endorsement_data" }
      : { path: "secondary_document_path", name: "secondary_document_original_name", mime: "secondary_document_mime_type", data: "secondary_document_data" });
  } catch (error) {
    return res.status(500).json({ message: "Failed to open the submitted document.", detail: error.message });
  }
});

app.get("/api/adm-deadline-alerts", requireLogin, async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first("id", "role", "lrn");
    if (!user) return res.status(404).json({ message: "Account not found." });

    const role = String(user.role || "").trim().toLowerCase();
    let requestorIds = [];
    if (role === "student") {
      const learner = await db("learners")
        .where({ learner_code: String(user.lrn || "").trim() })
        .first("adviser_user_id");
      if (learner && learner.adviser_user_id) requestorIds = [learner.adviser_user_id];
    } else if (role === "teacher") {
      requestorIds = [user.id];
    }

    let query = db("adm_requests")
      .where({ status: "approved" })
      .whereNotNull("duration_to")
      .select("id", "reason_for_adm", "duration_from", "duration_to", "requestor_name", "school");
    if (role === "student" || role === "teacher") {
      if (!requestorIds.length) return res.json({ alerts: [] });
      query = query.whereIn("requestor_user_id", requestorIds);
    } else if (role !== "admin") {
      return res.json({ alerts: [] });
    }

    const today = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Manila",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(new Date());
    const toUtcDay = (value) => {
      const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
      return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : NaN;
    };
    const todayUtc = toUtcDay(today);
    const requests = await query.orderBy("duration_to", "asc");
    const alerts = requests.map((item) => ({
      ...item,
      days_remaining: Math.round((toUtcDay(item.duration_to) - todayUtc) / 86400000)
    })).filter((item) => Number.isFinite(item.days_remaining) && item.days_remaining >= 0 && item.days_remaining <= 7);

    return res.json({ alerts, role, warning_window_days: 7 });
  } catch (error) {
    return res.status(500).json({ message: "Failed to check ADM duration warnings.", detail: error.message });
  }
});

app.get("/api/adm-requests/:id/approval-pdf", requireTeacherOrPrincipal, async (req, res) => {
  try {
    const requestId = String(req.params.id || "").trim();
    if (!requestId) {
      return res.status(400).json({ message: "ADM request id is required." });
    }

    const admRequest = await db("adm_requests")
      .where({ id: requestId, requestor_user_id: req.session.userId })
      .first(
        "id",
        "status",
        "request_date",
        "district",
        "school",
        "adm_focal",
        "reason_for_adm",
        "duration_from",
        "duration_to",
        "requestor_name",
        "reviewed_at"
      );

    if (!admRequest) {
      return res.status(404).json({ message: "ADM request not found." });
    }

    if (String(admRequest.status || "").trim().toLowerCase() !== "approved") {
      return res.status(409).json({ message: "The approval PDF is available only after this request is approved." });
    }

    if (!admRequest.reviewed_at || Number.isNaN(new Date(admRequest.reviewed_at).getTime())) {
      return res.status(409).json({ message: "This request has no recorded approval date. Please contact the administrator to verify the approval record." });
    }

    const approvalPdfPath = await createAdmApprovalPdf({
      requestId: admRequest.id,
      requestDate: admRequest.request_date,
      approvedAt: admRequest.reviewed_at,
      requestorName: admRequest.requestor_name,
      district: admRequest.district,
      school: admRequest.school,
      admFocal: admRequest.adm_focal
    });

    await db("adm_requests")
      .where({ id: requestId, requestor_user_id: req.session.userId })
      .update({ approval_pdf_path: approvalPdfPath });

    const outputFsPath = path.join(__dirname, ...approvalPdfPath.split("/"));
    res.setHeader("Cache-Control", "private, no-store");
    return res.download(outputFsPath, `Project-i-Track-ADM-Approval-${requestId}.pdf`);
  } catch (error) {
    return res.status(500).json({ message: "Failed to prepare the approval PDF.", detail: error.message });
  }
});

app.post(
  "/api/adm-requests",
  requireTeacherOrPrincipal,
  approvalRequestUpload.fields([
    { name: "psdsEndorsement", maxCount: 1 },
    { name: "secondarySupportingDocument", maxCount: 1 }
  ]),
  async (req, res) => {
    const uploadedPsdsFile = req.files && req.files.psdsEndorsement && req.files.psdsEndorsement[0]
      ? req.files.psdsEndorsement[0]
      : null;
    const uploadedSecondaryFile = req.files && req.files.secondarySupportingDocument && req.files.secondarySupportingDocument[0]
      ? req.files.secondarySupportingDocument[0]
      : null;

    try {
      const requestDate = String((req.body || {}).requestDate || "").trim();
      const learnerName = String((req.body || {}).learnerName || "").trim();
      const admFocal = String((req.body || {}).admFocal || "").trim();
      const reasonForAdm = String((req.body || {}).reasonForAdm || "").trim();
      const durationFrom = String((req.body || {}).durationFrom || "").trim();
      const durationTo = String((req.body || {}).durationTo || "").trim();
      const validDate = /^\d{4}-\d{2}-\d{2}$/;

      if (!requestDate) {
        deleteFileIfExists(uploadedPsdsFile && uploadedPsdsFile.path);
        deleteFileIfExists(uploadedSecondaryFile && uploadedSecondaryFile.path);
        return res.status(400).json({ message: "Request date is required." });
      }

      if (!admFocal) {
        deleteFileIfExists(uploadedPsdsFile && uploadedPsdsFile.path);
        deleteFileIfExists(uploadedSecondaryFile && uploadedSecondaryFile.path);
        return res.status(400).json({ message: "ADM focal is required." });
      }

      if (!learnerName || learnerName.length > 255) {
        deleteFileIfExists(uploadedPsdsFile && uploadedPsdsFile.path);
        deleteFileIfExists(uploadedSecondaryFile && uploadedSecondaryFile.path);
        return res.status(400).json({ message: "Student full name is required and must be 255 characters or fewer." });
      }

      if (!reasonForAdm) {
        deleteFileIfExists(uploadedPsdsFile && uploadedPsdsFile.path);
        deleteFileIfExists(uploadedSecondaryFile && uploadedSecondaryFile.path);
        return res.status(400).json({ message: "Reason for ADM is required." });
      }

      if (reasonForAdm.length > 1200) {
        deleteFileIfExists(uploadedPsdsFile && uploadedPsdsFile.path);
        deleteFileIfExists(uploadedSecondaryFile && uploadedSecondaryFile.path);
        return res.status(400).json({ message: "Reason for ADM must be 1,200 characters or fewer." });
      }

      if (!validDate.test(durationFrom) || !validDate.test(durationTo)) {
        deleteFileIfExists(uploadedPsdsFile && uploadedPsdsFile.path);
        deleteFileIfExists(uploadedSecondaryFile && uploadedSecondaryFile.path);
        return res.status(400).json({ message: "Select valid From and To dates for the ADM duration period." });
      }

      if (durationTo < durationFrom) {
        deleteFileIfExists(uploadedPsdsFile && uploadedPsdsFile.path);
        deleteFileIfExists(uploadedSecondaryFile && uploadedSecondaryFile.path);
        return res.status(400).json({ message: "The To date cannot be earlier than the From date." });
      }

      if (!uploadedPsdsFile || !uploadedSecondaryFile) {
        deleteFileIfExists(uploadedPsdsFile && uploadedPsdsFile.path);
        deleteFileIfExists(uploadedSecondaryFile && uploadedSecondaryFile.path);
        return res.status(400).json({ message: "Both PSDS Endorsement and Secondary Supporting Document files are required." });
      }

      const [psdsData, secondaryData] = await Promise.all([
        fs.promises.readFile(uploadedPsdsFile.path),
        fs.promises.readFile(uploadedSecondaryFile.path)
      ]);
      try {
        for (const bytes of [psdsData, secondaryData]) {
          if (bytes.subarray(0, 5).toString() !== "%PDF-") throw new Error("Invalid PDF signature.");
          const document = await PDFDocument.load(bytes);
          if (!document.getPageCount()) throw new Error("Empty PDF.");
        }
      } catch (_) {
        deleteFileIfExists(uploadedPsdsFile.path); deleteFileIfExists(uploadedSecondaryFile.path);
        return res.status(400).json({ message: "Upload readable PDF files only for both documents. Word documents, images, corrupted PDFs and files renamed to .pdf are not accepted." });
      }

      const user = await db("users")
        .where({ id: req.session.userId })
        .first("firstname", "lastname", "middlename", "district", "school");

      if (!user) {
        deleteFileIfExists(uploadedPsdsFile.path);
        deleteFileIfExists(uploadedSecondaryFile.path);
        return res.status(404).json({ message: "Teacher account not found." });
      }

      const requestorName = [String((user || {}).lastname || "").trim(), String((user || {}).firstname || "").trim(), String((user || {}).middlename || "").trim()]
        .filter(Boolean)
        .join(", ") || "N/A";
      const nowIso = new Date().toISOString();
      const requestIdentity = { learner_name: learnerName, school: String(user.school || "").trim(), district: String(user.district || "").trim(), school_year: getActiveSchoolYear(requestDate) };
      if (!requestIdentity.school || !requestIdentity.district) {
        deleteFileIfExists(uploadedPsdsFile.path); deleteFileIfExists(uploadedSecondaryFile.path);
        return res.status(400).json({ message: "Your account must have an assigned school and district before submitting an FLP request." });
      }
      const duplicate = await findActiveFlpDuplicate(db, requestIdentity);
      if (duplicate) {
        deleteFileIfExists(uploadedPsdsFile.path); deleteFileIfExists(uploadedSecondaryFile.path);
        return res.status(409).json({ code: "DUPLICATE_FLP_REQUEST", message: "A " + duplicate.status + " FLP request already exists for " + learnerName + " at " + requestIdentity.school + ", " + requestIdentity.district + " for school year " + requestIdentity.school_year + ". Please use the existing request instead of submitting another one." });
      }
      await db("adm_requests").insert({
        id: crypto.randomUUID(),
		duplicate_guard: flpDuplicateGuard(requestIdentity),
		school_year: getActiveSchoolYear(requestDate),
        requestor_user_id: req.session.userId,
        request_date: requestDate,
        district: String((user || {}).district || "N/A").trim() || "N/A",
        school: String((user || {}).school || "N/A").trim() || "N/A",
        learner_name: learnerName,
        learner_name_key: normalizeLearnerNameKey(learnerName),
        adm_focal: admFocal,
        reason_for_adm: reasonForAdm,
        duration_from: durationFrom,
        duration_to: durationTo,
        requestor_name: requestorName,
        psds_endorsement_path: path.posix.join("uploads", "approval-requests", path.basename(String(uploadedPsdsFile.filename || "").trim())),
        secondary_document_path: path.posix.join("uploads", "approval-requests", path.basename(String(uploadedSecondaryFile.filename || "").trim())),
        psds_endorsement_original_name: path.basename(String(uploadedPsdsFile.originalname || "PSDS-Endorsement")),
        psds_endorsement_mime_type: String(uploadedPsdsFile.mimetype || "application/octet-stream"),
        psds_endorsement_data: psdsData,
        psds_endorsement_durable: true,
        secondary_document_original_name: path.basename(String(uploadedSecondaryFile.originalname || "Secondary-Supporting-Document")),
        secondary_document_mime_type: String(uploadedSecondaryFile.mimetype || "application/octet-stream"),
        secondary_document_data: secondaryData,
        secondary_document_durable: true,
        status: "pending",
        created_at: nowIso,
        updated_at: nowIso
      });

      broadcastAdmRequestUpdate({ created_at: nowIso });

      return res.json({ message: "ADM request submitted." });
    } catch (error) {
      deleteFileIfExists(uploadedPsdsFile && uploadedPsdsFile.path);
      deleteFileIfExists(uploadedSecondaryFile && uploadedSecondaryFile.path);
      if (/duplicate_guard/i.test(String(error.message || "") + String(error.constraint || ""))) {
        return res.status(409).json({ code: "DUPLICATE_FLP_REQUEST", message: "An FLP request for this learner, school, district and school year was already submitted. Please use the existing request." });
      }
      return res.status(500).json({ message: "Failed to create ADM request.", detail: error.message });
    }
  }
);

app.get("/api/admin/adm-requests", requireAdmin, async (req, res) => {
  try {
    const requests = await db("adm_requests as ar")
      .leftJoin("users as u", "u.id", "ar.requestor_user_id")
      .select(
        "ar.id",
        "ar.request_date",
        "ar.district",
        "ar.school",
        "ar.learner_name",
        "ar.adm_focal",
        "ar.reason_for_adm",
        "ar.duration_from",
        "ar.duration_to",
        "ar.requestor_name",
        "ar.psds_endorsement_path",
        "ar.secondary_document_path",
        "ar.status",
        "ar.review_note",
        "ar.reviewed_by",
        "ar.reviewed_at",
        "ar.created_at",
        "u.email as requestor_email"
      )
      .orderBy("ar.created_at", "desc");

    return res.json({ requests });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch admin ADM requests.", detail: error.message });
  }
});

app.get("/api/admin/approval-dashboard-requests", requireAdmin, async (req, res) => {
  try {
    const [learnerRequests, teacherRequests] = await Promise.all([
      db("approval_requests")
        .select(
          "id",
          "learner_id",
          "district",
          "school",
          "requestor_name",
          "learner_name",
          "document_path",
          "status",
          "review_note",
          "reviewed_by",
          "reviewed_at",
          "created_at",
          "updated_at"
        )
        .orderBy("created_at", "desc"),
      db("adm_requests as ar")
        .leftJoin("users as u", "u.id", "ar.requestor_user_id")
        .select(
          "ar.id",
          "ar.request_date",
          "ar.district",
          "ar.school",
          "ar.learner_name",
          "ar.adm_focal",
          "ar.reason_for_adm",
          "ar.duration_from",
          "ar.duration_to",
          "ar.requestor_name",
          "ar.psds_endorsement_path",
          "ar.secondary_document_path",
          "ar.status",
          "ar.review_note",
          "ar.reviewed_by",
          "ar.reviewed_at",
          "ar.created_at",
          "ar.updated_at",
          "u.email as requestor_email"
        )
        .orderBy("ar.created_at", "desc")
    ]);

    const requests = learnerRequests
      .map((item) => Object.assign({}, item, { request_kind: "learner" }))
      .concat(teacherRequests.map((item) => Object.assign({}, item, { request_kind: "teacher" })))
      .sort((left, right) => {
        const leftDate = new Date(left.created_at || left.request_date || 0).getTime();
        const rightDate = new Date(right.created_at || right.request_date || 0).getTime();
        return rightDate - leftDate;
      });

    return res.json({ requests });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch approval dashboard requests.", detail: error.message });
  }
});

app.get("/api/admin/adm-requests/stream", requireAdmin, (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  if (typeof res.flushHeaders === "function") {
    res.flushHeaders();
  }

  res.write("event: ping\\ndata: connected\\n\\n");
  admRequestStreamClients.add(res);

  req.on("close", () => {
    admRequestStreamClients.delete(res);
  });
});

app.get("/api/adm-requests/stream", requireTeacherOrPrincipal, (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  if (typeof res.flushHeaders === "function") {
    res.flushHeaders();
  }

  const client = {
    userId: String(req.session.userId || "").trim(),
    response: res
  };

  res.write("event: ping\\ndata: connected\\n\\n");
  teacherAdmRequestStreamClients.add(client);

  req.on("close", () => {
    teacherAdmRequestStreamClients.delete(client);
  });
});

app.get("/api/admin/approval-requests/export", requireAdmin, async (req, res) => {
  try {
    const [learnerRequests, teacherRequests] = await Promise.all([
      db("approval_requests")
        .select(
          "id",
          "district",
          "school",
          "requestor_name",
          "learner_name",
          "document_path",
          "status",
          "review_note",
          "reviewed_by",
          "reviewed_at",
          "created_at"
        )
        .orderBy("created_at", "desc"),
      db("adm_requests")
        .select(
          "id",
          "request_date",
          "district",
          "school",
          "learner_name",
          "adm_focal",
          "requestor_name",
          "psds_endorsement_path",
          "secondary_document_path",
          "status",
          "review_note",
          "reviewed_by",
          "reviewed_at",
          "created_at"
        )
        .orderBy("created_at", "desc")
    ]);

    const exportRows = [];

    learnerRequests.forEach((item) => {
      exportRows.push({
        RequestType: "Learner Approval Request",
        DateRequested: String(item.created_at || "").trim(),
        District: String(item.district || "").trim(),
        School: String(item.school || "").trim(),
        Requestor: String(item.requestor_name || "").trim(),
        Details: String(item.learner_name || "").trim() ? `Learner: ${String(item.learner_name || "").trim()}` : "",
        DocumentsSubmitted: path.basename(String(item.document_path || "").trim()),
        DocumentPaths: String(item.document_path || "").trim(),
        Result: String(item.review_note || "").trim(),
        ReviewedBy: String(item.reviewed_by || "").trim(),
        ReviewedAt: String(item.reviewed_at || "").trim(),
        Status: getStatusLabel(item.status)
      });
    });

    teacherRequests.forEach((item) => {
      const psdsPath = String(item.psds_endorsement_path || "").trim();
      const secondaryPath = String(item.secondary_document_path || "").trim();
      exportRows.push({
        RequestType: "Teacher ADM Request",
        DateRequested: String(item.request_date || item.created_at || "").trim(),
        District: String(item.district || "").trim(),
        School: String(item.school || "").trim(),
        Requestor: String(item.requestor_name || "").trim(),
        Details: [`Student: ${String(item.learner_name || "N/A").trim() || "N/A"}`, `ADM Focal: ${String(item.adm_focal || "N/A").trim() || "N/A"}`].join(" | "),
        DocumentsSubmitted: [path.basename(psdsPath), path.basename(secondaryPath)].filter(Boolean).join(" | "),
        DocumentPaths: [psdsPath, secondaryPath].filter(Boolean).join(" | "),
        Result: String(item.review_note || "").trim(),
        ReviewedBy: String(item.reviewed_by || "").trim(),
        ReviewedAt: String(item.reviewed_at || "").trim(),
        Status: getStatusLabel(item.status)
      });
    });

    exportRows.sort((left, right) => {
      const leftDate = new Date(left.DateRequested || 0).getTime();
      const rightDate = new Date(right.DateRequested || 0).getTime();
      return rightDate - leftDate;
    });

    const fileBuffer = await createTemplatedExcelBuffer({
      title: "ADM Approval Dashboard",
      sheetName: "ADM Approval Dashboard",
      rows: exportRows,
      emptyRow: { RequestType: "", DateRequested: "", District: "", School: "", Requestor: "", Details: "", DocumentsSubmitted: "", DocumentPaths: "", Result: "", ReviewedBy: "", ReviewedAt: "", Status: "" }
    });

    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    res.setHeader("Content-Disposition", `attachment; filename="adm-approval-report-${Date.now()}.docx"`);
    return res.send(fileBuffer);
  } catch (error) {
    return res.status(500).json({ message: "Failed to export ADM approval dashboard.", detail: error.message });
  }
});

app.post("/api/admin/adm-requests/:id/status", requireAdmin, async (req, res) => {
  try {
    const requestId = String(req.params.id || "").trim();
    const status = String((req.body || {}).status || "").trim().toLowerCase();
    const pinCode = String((req.body || {}).pinCode || "").trim();
    const reviewNote = String((req.body || {}).reviewNote || "").trim();
    const validStatuses = ["approved", "revise"];
    const finalStatus = status === "revise" ? "disapproved" : status;

    if (!requestId || !validStatuses.includes(status)) {
      return res.status(400).json({ message: "Valid request id and status are required." });
    }

    if (status === "revise" && !reviewNote) {
      return res.status(400).json({ message: "Enter a revision statement before saving." });
    }
    if (reviewNote.length > 2000) {
      return res.status(400).json({ message: "Revision statements are limited to 2,000 characters." });
    }

    if (status === "approved" && pinCode !== ADM_APPROVAL_PIN) {
      return res.status(403).json({ message: "Invalid approval PIN code." });
    }

    const admRequest = await db("adm_requests as ar")
      .leftJoin("users as u", "u.id", "ar.requestor_user_id")
      .where("ar.id", requestId)
      .first(
        "ar.id",
        "ar.status",
        "ar.request_date",
        "ar.district",
        "ar.school",
        "ar.adm_focal",
        "ar.reason_for_adm",
        "ar.duration_from",
        "ar.duration_to",
        "ar.requestor_name",
        "ar.requestor_user_id",
        "u.email as requestor_email"
      );

    if (!admRequest) {
      return res.status(404).json({ message: "ADM request not found." });
    }

    if (["approved", "disapproved"].includes(String(admRequest.status || "").trim().toLowerCase())) {
      return res.status(409).json({ message: "This ADM request has already received a final decision." });
    }

    const reviewerContext = await resolveAdminReviewerContext(req);
    const nowIso = new Date().toISOString();
    let approvalPdfPath = null;

    if (status === "approved") {
      approvalPdfPath = await createAdmApprovalPdf({
        requestId,
        requestDate: admRequest.request_date,
        approvedAt: nowIso,
        requestorName: admRequest.requestor_name,
        district: admRequest.district,
        school: admRequest.school,
        admFocal: admRequest.adm_focal
      });
    }

    const updated = await db("adm_requests")
      .where({ id: requestId })
      .update({
        status: finalStatus,
        ...(finalStatus === "disapproved" ? { duplicate_guard: null } : {}),
        approval_pdf_path: approvalPdfPath,
        review_note: reviewNote || null,
        reviewed_by: reviewerContext.reviewerName,
        reviewed_by_user_id: reviewerContext.reviewerUserId,
        reviewed_at: nowIso,
        updated_at: nowIso
      });

    if (!updated) {
      return res.status(404).json({ message: "ADM request not found." });
    }

    const recipientEmail = normalizeEmail((admRequest || {}).requestor_email || "");
    if (recipientEmail) {
      try {
        await sendAdmRequestStatusEmail({
          email: recipientEmail,
          requestorName: admRequest.requestor_name,
          status: finalStatus,
          reviewNote,
          requestDate: admRequest.request_date,
          approvedAt: nowIso,
          district: admRequest.district,
          school: admRequest.school,
          admFocal: admRequest.adm_focal,
          approvalPdfPath
        });
      } catch (mailError) {
        console.warn("ADM request status email failed:", mailError.message);
      }
    }

    broadcastTeacherAdmRequestStatusUpdate(admRequest.requestor_user_id, {
      id: requestId,
      status: finalStatus,
      approval_pdf_path: approvalPdfPath,
      review_note: reviewNote || null,
      reviewed_by: reviewerContext.reviewerName,
      reviewed_at: nowIso
    });

    return res.json({
      message: finalStatus === "approved"
        ? "ADM request approved. The requester was notified and the approval PDF is ready."
        : "ADM request disapproved. The requester must submit a new request.",
      approval_pdf_path: approvalPdfPath
    });
  } catch (error) {
    return res.status(500).json({ message: "Failed to update ADM request.", detail: error.message });
  }
});

app.get("/api/approval-requests", requireLogin, async (req, res) => {
  try {
    const requests = await db("approval_requests")
      .where({ requestor_user_id: req.session.userId })
      .select("id", "learner_id", "district", "school", "requestor_name", "learner_name", "document_path", "status", "review_note", "reviewed_by", "reviewed_at", "created_at", "updated_at")
      .orderBy("created_at", "desc");

    return res.json({ requests });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch approval requests.", detail: error.message });
  }
});

app.post("/api/approval-requests", requireLogin, approvalRequestUpload.single("document"), async (req, res) => {
  try {
    const learnerId = String((req.body || {}).learnerId || "").trim();
    if (!learnerId) {
      deleteFileIfExists(req.file && req.file.path);
      return res.status(400).json({ message: "learnerId is required." });
    }

    if (!req.file) {
      return res.status(400).json({ message: "Document file is required." });
    }

    const learner = await db("learners")
      .where({ id: learnerId, user_id: req.session.userId })
      .first("id", "district", "school", "family_name", "firstname", "middlename");

    if (!learner) {
      deleteFileIfExists(req.file && req.file.path);
      return res.status(404).json({ message: "Learner record not found." });
    }

    const existingPending = await db("approval_requests")
      .where({ learner_id: learnerId, requestor_user_id: req.session.userId, status: "pending" })
      .first("id");

    if (existingPending) {
      deleteFileIfExists(req.file && req.file.path);
      return res.status(409).json({ message: "An approval request for this learner is already pending." });
    }

    const user = await db("users")
      .where({ id: req.session.userId })
      .first("firstname", "lastname", "middlename");

    const requestorName = [String((user || {}).lastname || "").trim(), String((user || {}).firstname || "").trim(), String((user || {}).middlename || "").trim()]
      .filter(Boolean)
      .join(", ") || "N/A";
    const learnerName = [String(learner.family_name || "").trim(), String(learner.firstname || "").trim(), String(learner.middlename || "").trim()]
      .filter(Boolean)
      .join(", ") || "N/A";
    const nowIso = new Date().toISOString();
    const documentData = await fs.promises.readFile(req.file.path);

    await db("approval_requests").insert({
      id: crypto.randomUUID(),
	  school_year: getActiveSchoolYear(nowIso),
      learner_id: learnerId,
      requestor_user_id: req.session.userId,
      district: String(learner.district || "N/A").trim() || "N/A",
      school: String(learner.school || "N/A").trim() || "N/A",
      requestor_name: requestorName,
      learner_name: learnerName,
      document_path: path.posix.join("uploads", "approval-requests", path.basename(String(req.file.filename || "").trim())),
      document_original_name: path.basename(String(req.file.originalname || "approval-document")),
      document_mime_type: String(req.file.mimetype || "application/octet-stream"),
      document_data: documentData,
      document_durable: true,
      status: "pending",
      created_at: nowIso,
      updated_at: nowIso
    });

    return res.json({ message: "ADM approval request submitted." });
  } catch (error) {
    deleteFileIfExists(req.file && req.file.path);
    return res.status(500).json({ message: "Failed to create approval request.", detail: error.message });
  }
});

app.post("/api/approval-requests/:id/document", requireLogin, approvalRequestUpload.single("document"), async (req, res) => {
  try {
    const requestId = String(req.params.id || "").trim();
    if (!requestId) {
      deleteFileIfExists(req.file && req.file.path);
      return res.status(400).json({ message: "Request id is required." });
    }

    if (!req.file) {
      return res.status(400).json({ message: "Document file is required." });
    }

    const requestRow = await db("approval_requests")
      .where({ id: requestId, requestor_user_id: req.session.userId })
      .first("id", "status", "document_path");

    if (!requestRow) {
      deleteFileIfExists(req.file && req.file.path);
      return res.status(404).json({ message: "Approval request not found." });
    }

    const status = String(requestRow.status || "pending").trim().toLowerCase();
    if (status === "approved") {
      deleteFileIfExists(req.file && req.file.path);
      return res.status(400).json({ message: "Approved requests can no longer replace documents." });
    }

    const newDocumentPath = path.posix.join("uploads", "approval-requests", path.basename(String(req.file.filename || "").trim()));
    const documentData = await fs.promises.readFile(req.file.path);
    await db("approval_requests")
      .where({ id: requestId, requestor_user_id: req.session.userId })
      .update({
        document_path: newDocumentPath,
        document_original_name: path.basename(String(req.file.originalname || "approval-document")),
        document_mime_type: String(req.file.mimetype || "application/octet-stream"),
        document_data: documentData,
        document_durable: true,
        updated_at: new Date().toISOString()
      });

    const oldUploadPath = resolveApprovalUploadPath(requestRow.document_path);
    if (oldUploadPath) {
      deleteFileIfExists(oldUploadPath);
    }

    return res.json({ message: "Approval request document replaced.", documentPath: newDocumentPath });
  } catch (error) {
    deleteFileIfExists(req.file && req.file.path);
    return res.status(500).json({ message: "Failed to replace approval request document.", detail: error.message });
  }
});

app.get("/api/admin/approval-requests", requireAdmin, async (req, res) => {
  try {
    const requests = await db("approval_requests")
      .select("id", "learner_id", "district", "school", "requestor_name", "learner_name", "document_path", "status", "review_note", "reviewed_by", "reviewed_at", "created_at", "updated_at")
      .orderBy([
        { column: "status", order: "asc" },
        { column: "created_at", order: "desc" }
      ]);

    return res.json({ requests });
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch admin approval requests.", detail: error.message });
  }
});

app.get("/api/admin/approval-requests/:id/document", requireAdmin, async (req, res) => {
  try {
    const row = await db("approval_requests")
      .where({ id: String(req.params.id || "") })
      .first("document_path", "document_original_name", "document_mime_type", "document_data");
    if (!row) return res.status(404).json({ message: "Approval request not found." });
    return sendApprovalDocument(res, row, { path: "document_path", name: "document_original_name", mime: "document_mime_type", data: "document_data" });
  } catch (error) {
    return res.status(500).json({ message: "Failed to open the submitted document.", detail: error.message });
  }
});

app.post("/api/admin/approval-requests/:id/status", requireAdmin, async (req, res) => {
  try {
    const requestId = String(req.params.id || "").trim();
    const status = String((req.body || {}).status || "").trim().toLowerCase();
    const pinCode = String((req.body || {}).pinCode || "").trim();
    const reviewNote = String((req.body || {}).reviewNote || "").trim();
    const validStatuses = ["approved", "revise"];
    const finalStatus = status === "revise" ? "disapproved" : status;

    if (!requestId || !validStatuses.includes(status)) {
      return res.status(400).json({ message: "Valid request id and status are required." });
    }

    if (status === "revise" && !reviewNote) {
      return res.status(400).json({ message: "Enter a revision statement before saving." });
    }
    if (reviewNote.length > 2000) {
      return res.status(400).json({ message: "Revision statements are limited to 2,000 characters." });
    }

    if (status === "approved" && pinCode !== ADM_APPROVAL_PIN) {
      return res.status(403).json({ message: "Invalid approval PIN code." });
    }

    const approvalRequest = await db("approval_requests as ar")
      .leftJoin("users as u", "u.id", "ar.requestor_user_id")
      .where("ar.id", requestId)
      .first(
        "ar.id",
        "ar.status",
        "ar.requestor_name",
        "ar.learner_name",
        "ar.requestor_user_id",
        "u.email as requestor_email"
      );

    if (!approvalRequest) {
      return res.status(404).json({ message: "Approval request not found." });
    }

    if (["approved", "disapproved"].includes(String(approvalRequest.status || "").trim().toLowerCase())) {
      return res.status(409).json({ message: "This approval request has already received a final decision." });
    }

    const reviewerContext = await resolveAdminReviewerContext(req);
    const nowIso = new Date().toISOString();

    const updated = await db("approval_requests")
      .where({ id: requestId })
      .update({
        status: finalStatus,
        review_note: reviewNote || null,
        reviewed_by: reviewerContext.reviewerName,
        reviewed_by_user_id: reviewerContext.reviewerUserId,
        reviewed_at: nowIso,
        updated_at: nowIso
      });

    if (!updated) {
      return res.status(404).json({ message: "Approval request not found." });
    }

    const recipientEmail = normalizeEmail((approvalRequest || {}).requestor_email || "");
    if (recipientEmail) {
      try {
        await sendApprovalRequestStatusEmail({
          email: recipientEmail,
          requestorName: approvalRequest.requestor_name,
          learnerName: approvalRequest.learner_name,
          status: finalStatus,
          reviewNote
        });
      } catch (mailError) {
        console.warn("Approval status email failed:", mailError.message);
      }
    }

    return res.json({ message: finalStatus === "approved" ? "Approval request approved." : "Approval request disapproved. The requester must submit a new request." });
  } catch (error) {
    return res.status(500).json({ message: "Failed to update approval request.", detail: error.message });
  }
});

function getLearningResourceElapsedSeconds(startedAt, endedAt) {
  const started = new Date(startedAt || "").getTime();
  const ended = new Date(endedAt || "").getTime();
  if (!Number.isFinite(started) || !Number.isFinite(ended) || ended < started) return null;
  return Math.floor((ended - started) / 1000);
}

function formatLearningResourceElapsed(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "Not started";
  const totalMinutes = Math.floor(seconds / 60);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days) return `${days}d ${hours}h ${minutes}m`;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m`;
  return `${seconds}s`;
}

function safeTrackingFilenamePart(value, fallback) {
  const normalized = String(value || "").trim().replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return normalized || fallback;
}

function buildAnswerTrackingFilename(row, learner) {
  const originalExtension = path.extname(String(row.answer_original_name || "")) || ".pdf";
  const completed = new Date(row.submitted_at || "");
  let completedStamp = "Pending";
  if (!Number.isNaN(completed.getTime())) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Manila",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).formatToParts(completed).filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
    completedStamp = `${parts.year}${parts.month}${parts.day}-${parts.hour}${parts.minute}`;
  }
  const elapsedSeconds = getLearningResourceElapsedSeconds(row.started_at, row.submitted_at);
  const elapsed = formatLearningResourceElapsed(elapsedSeconds).replace(/\s+/g, "-");
  const learnerCode = safeTrackingFilenamePart(learner && learner.learner_code, "Student");
  const type = safeTrackingFilenamePart(row.resource_type, "Resource");
  return `${learnerCode}_T${Number(row.term || 1)}_${type}-${Number(row.module_number || 1)}_Completed-${completedStamp}_Elapsed-${elapsed}${originalExtension.toLowerCase()}`;
}

function getStoredFileBuffer(value) {
  if (!value) return null;
  if (Buffer.isBuffer(value)) return value;
  if (value && value.type === "Buffer" && Array.isArray(value.data)) return Buffer.from(value.data);
  if (value instanceof Uint8Array) return Buffer.from(value);
  return null;
}

function hasAvailableAnswerFile(row) {
  if (Boolean(row && row.answer_file_durable) || getStoredFileBuffer(row && row.answer_file_data)) return true;
  const storedPath = String((row && row.answer_stored_path) || "");
  if (!storedPath) return false;
  const absolutePath = path.resolve(__dirname, storedPath);
  const uploadRoot = path.resolve(LEARNING_RESOURCE_UPLOAD_DIR);
  return absolutePath.startsWith(uploadRoot + path.sep) && fs.existsSync(absolutePath);
}

function hasAvailableResourceFile(row) {
  if (Boolean(row && row.resource_file_durable) || getStoredFileBuffer(row && row.resource_file_data)) return true;
  const storedPath = String((row && row.stored_path) || "");
  if (!storedPath) return false;
  const absolutePath = path.resolve(__dirname, storedPath);
  const uploadRoot = path.resolve(LEARNING_RESOURCE_UPLOAD_DIR);
  return absolutePath.startsWith(uploadRoot + path.sep) && fs.existsSync(absolutePath);
}

const LEARNING_RESOURCE_LIST_COLUMNS = [
  "id", "school_year", "teacher_user_id", "student_user_id", "learner_id", "resource_type", "title", "subject", "description",
  "term", "module_number", "status", "started_at", "answer_original_name", "answer_stored_path", "answer_mime_type",
  "answer_file_size", "answer_file_durable", "submitted_at", "final_grade", "graded_at", "graded_by_user_id",
  "original_name", "stored_path", "mime_type", "file_size", "resource_file_durable", "created_at"
];

function serializeLearningResource(row, learner, student) {
  const elapsedSeconds = getLearningResourceElapsedSeconds(row.started_at, row.submitted_at || (row.status === "ongoing" ? new Date().toISOString() : null));
  const answerFileAvailable = hasAvailableAnswerFile(row);
  const resourceFileAvailable = hasAvailableResourceFile(row);
  return {
    id: row.id,
	school_year: row.school_year || getActiveSchoolYear(row.created_at),
    resource_type: row.resource_type,
    title: row.title,
    subject: row.subject || "",
    description: row.description || "",
    term: Number(row.term || 1),
    module_number: Number(row.module_number || 1),
    status: String(row.status || "assigned"),
    started_at: row.started_at || null,
    submitted_at: row.submitted_at || null,
    elapsed_seconds: elapsedSeconds,
    elapsed_label: formatLearningResourceElapsed(elapsedSeconds),
    answer_original_name: row.answer_original_name || "",
    answer_tracking_name: row.answer_stored_path ? buildAnswerTrackingFilename(row, learner) : "",
    answer_file_available: answerFileAvailable,
    answer_file_size: Number(row.answer_file_size || 0),
    final_grade: row.final_grade == null ? null : Number(row.final_grade),
    graded_at: row.graded_at || null,
    original_name: row.original_name,
    mime_type: row.mime_type || "application/octet-stream",
    file_size: Number(row.file_size || 0),
    resource_file_available: resourceFileAvailable,
    created_at: row.created_at,
    learner_id: row.learner_id,
    learner_lrn: learner ? learner.learner_code : "",
    learner_name: learner ? [learner.firstname, learner.middlename, learner.family_name].filter(Boolean).join(" ") : "",
    student_presence: getStudentPresence(student),
    preview_url: resourceFileAvailable ? `/api/learning-resources/${encodeURIComponent(row.id)}/file?mode=preview` : "",
    download_url: resourceFileAvailable ? `/api/learning-resources/${encodeURIComponent(row.id)}/file?mode=download` : "",
    answer_preview_url: answerFileAvailable ? `/api/learning-resources/${encodeURIComponent(row.id)}/answer-file?mode=preview` : "",
    answer_download_url: answerFileAvailable ? `/api/learning-resources/${encodeURIComponent(row.id)}/answer-file?mode=download` : ""
  };
}

app.get("/api/learning-resources", requireLogin, async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first();
    const role = String((user && user.role) || "").toLowerCase();
    let query = db("learning_resources").select(LEARNING_RESOURCE_LIST_COLUMNS);
    if (role === "student") query = query.where({ student_user_id: user.id });
    else if (role === "teacher") query = query.where({ teacher_user_id: user.id });
    else if (role !== "admin") return res.status(403).json({ message: "Learning resource access is not available for this account." });
    const rows = await query.orderBy("created_at", "desc");
    const learnerIds = [...new Set(rows.map((row) => row.learner_id).filter(Boolean))];
    const learners = learnerIds.length ? await db("learners").whereIn("id", learnerIds) : [];
    const studentIds = [...new Set(rows.map((row) => row.student_user_id).filter(Boolean))];
    const students = studentIds.length ? await db("users").whereIn("id", studentIds).select("id", "last_seen_at", "active_session_id") : [];
    const learnerById = new Map(learners.map((learner) => [String(learner.id), learner]));
    const studentById = new Map(students.map((student) => [String(student.id), student]));
    return res.json({ resources: rows.map((row) => serializeLearningResource(row, learnerById.get(String(row.learner_id)), studentById.get(String(row.student_user_id)))), role });
  } catch (error) {
    return res.status(500).json({ message: "Unable to load learning resources.", detail: error.message });
  }
});

app.get("/api/approval-requests/:id/document", requireLogin, async (req, res) => {
  try {
    const row = await db("approval_requests")
      .where({ id: String(req.params.id || ""), requestor_user_id: req.session.userId })
      .first("document_path", "document_original_name", "document_mime_type", "document_data");
    if (!row) return res.status(404).json({ message: "Approval request not found." });
    return sendApprovalDocument(res, row, { path: "document_path", name: "document_original_name", mime: "document_mime_type", data: "document_data" });
  } catch (error) {
    return res.status(500).json({ message: "Failed to open the submitted document.", detail: error.message });
  }
});

app.get("/api/admin/adm-requests/:id/documents/:kind", requireAdmin, async (req, res) => {
  try {
    const kind = String(req.params.kind || "").toLowerCase();
    if (!["psds", "secondary"].includes(kind)) return res.status(400).json({ message: "Unknown document type." });
    const row = await db("adm_requests")
      .where({ id: String(req.params.id || "") })
      .first("psds_endorsement_path", "psds_endorsement_original_name", "psds_endorsement_mime_type", "psds_endorsement_data", "secondary_document_path", "secondary_document_original_name", "secondary_document_mime_type", "secondary_document_data");
    if (!row) return res.status(404).json({ message: "ADM request not found." });
    return sendApprovalDocument(res, row, kind === "psds"
      ? { path: "psds_endorsement_path", name: "psds_endorsement_original_name", mime: "psds_endorsement_mime_type", data: "psds_endorsement_data" }
      : { path: "secondary_document_path", name: "secondary_document_original_name", mime: "secondary_document_mime_type", data: "secondary_document_data" });
  } catch (error) {
    return res.status(500).json({ message: "Failed to open the submitted document.", detail: error.message });
  }
});

app.get("/api/admin/learning-resources-overview", requireAdmin, async (req, res) => {
  try {
    const [resources, teachers, students, learners] = await Promise.all([
      db("learning_resources").select(LEARNING_RESOURCE_LIST_COLUMNS).orderBy("created_at", "desc"),
      db("users").whereIn("role", ["teacher", "admin"]).orderBy("lastname", "asc"),
      db("users").where({ role: "student" }).orderBy("lastname", "asc"),
      db("learners").select("id", "learner_code", "firstname", "middlename", "family_name", "grade", "school")
    ]);
    const teacherAccounts = teachers.filter((user) => String(user.role || "").toLowerCase() === "teacher");
    const teacherById = new Map(teachers.map((user) => [String(user.id), user]));
    const studentById = new Map(students.map((user) => [String(user.id), user]));
    const learnerById = new Map(learners.map((learner) => [String(learner.id), learner]));
    const fullName = (user) => [user && user.firstname, user && user.middlename, user && user.lastname].filter(Boolean).join(" ").trim() || "—";
    const activity = resources.map((resource) => {
      const learner = learnerById.get(String(resource.learner_id));
      const teacher = teacherById.get(String(resource.teacher_user_id)) || {};
      const student = studentById.get(String(resource.student_user_id)) || {};
      return {
        ...serializeLearningResource(resource, learner, student),
        teacher_name: fullName(teacher),
        teacher_school: teacher.school || "",
        student_name: fullName(student),
        student_lrn: student.lrn || (learner && learner.learner_code) || ""
      };
    });
    const teacherSummary = teacherAccounts.map((teacher) => {
      const uploaded = resources.filter((resource) => String(resource.teacher_user_id) === String(teacher.id));
      return { id: teacher.id, name: fullName(teacher), school: teacher.school || "", district: teacher.district || "", uploads: uploaded.length, students: new Set(uploaded.map((item) => String(item.student_user_id))).size, completed: uploaded.filter((item) => item.status === "done").length };
    });
    const studentSummary = students.map((student) => {
      const assigned = resources.filter((resource) => String(resource.student_user_id) === String(student.id));
      return { id: student.id, name: fullName(student), lrn: student.lrn || "", school: student.school || "", district: student.district || "", assigned: assigned.length, ongoing: assigned.filter((item) => item.status === "ongoing").length, completed: assigned.filter((item) => item.status === "done").length, presence: getStudentPresence(student) };
    });
    const districtReference = loadDistrictSchoolReference();
    const districtNames = Array.from(new Set([
      ...(districtReference.districts || []),
      ...students.map((student) => String(student.district || "").trim()),
      ...teacherAccounts.map((teacher) => String(teacher.district || "").trim())
    ].filter(Boolean)));
    const districtKey = (value) => String(value || "").trim().toLocaleLowerCase("en-PH");
    const districts = districtNames.map((district) => {
      const key = districtKey(district);
      const districtStudents = students.filter((student) => districtKey(student.district) === key);
      const districtTeachers = teacherAccounts.filter((teacher) => districtKey(teacher.district) === key);
      const studentIds = new Set(districtStudents.map((student) => String(student.id)));
      const districtResources = resources.filter((resource) => studentIds.has(String(resource.student_user_id)));
      return {
        district,
        teachers: districtTeachers.length,
        students: districtStudents.length,
        assigned: districtResources.filter((item) => item.status === "assigned").length,
        ongoing: districtResources.filter((item) => item.status === "ongoing").length,
        completed: districtResources.filter((item) => item.status === "done").length
      };
    }).sort((a, b) => a.district.localeCompare(b.district, "en-PH"));
    return res.json({
      totals: { uploads: resources.length, teachers: teacherAccounts.length, students: students.length, assigned: resources.filter((item) => item.status === "assigned").length, ongoing: resources.filter((item) => item.status === "ongoing").length, completed: resources.filter((item) => item.status === "done").length },
      activity,
      teachers: teacherSummary,
      students: studentSummary,
      districts
    });
  } catch (error) {
    return res.status(500).json({ message: "Unable to load the administrator learning resources overview.", detail: error.message });
  }
});

app.post("/api/learning-resources", requireTeacher, learningResourceUpload.single("resource_file"), async (req, res) => {
  try {
    const learnerId = String((req.body || {}).learner_id || "").trim();
    const title = String((req.body || {}).title || "").trim();
    const resourceType = String((req.body || {}).resource_type || "").trim();
    const term = Number((req.body || {}).term || 0);
    const moduleNumber = Number((req.body || {}).module_number || 0);
    if (!req.file) return res.status(400).json({ message: "Select a learning resource file to upload." });
    if (!learnerId || !title || !["Module", "Learning Activity Sheet"].includes(resourceType) || ![1, 2, 3].includes(term) || !Number.isInteger(moduleNumber) || moduleNumber < 1 || moduleNumber > 100) {
      deleteFileIfExists(req.file.path);
      return res.status(400).json({ message: "Student, resource type, title, and file are required." });
    }
    const role = String(req.session.role || "").toLowerCase();
    let learnerQuery = db("learners").where({ id: learnerId });
    if (role !== "admin") learnerQuery = learnerQuery.andWhere({ user_id: req.session.userId });
    const learner = await learnerQuery.first();
    if (!learner) {
      deleteFileIfExists(req.file.path);
      return res.status(404).json({ message: "The selected learner is unavailable for this account." });
    }
    const student = await db("users").where({ lrn: String(learner.learner_code || "").trim(), role: "student" }).first();
    if (!student) {
      deleteFileIfExists(req.file.path);
      return res.status(409).json({ message: "The selected learner does not have a student account yet." });
    }
    const id = crypto.randomUUID();
    const resourceFileData = await fs.promises.readFile(req.file.path);
    const row = {
      id,
	  school_year: getActiveSchoolYear(),
      teacher_user_id: req.session.userId,
      student_user_id: student.id,
      learner_id: learner.id,
      resource_type: resourceType,
      term,
      module_number: moduleNumber,
      status: "assigned",
      title,
      subject: String((req.body || {}).subject || "").trim(),
      description: String((req.body || {}).description || "").trim(),
      original_name: path.basename(String(req.file.originalname || "learning-resource")),
      stored_path: path.relative(__dirname, req.file.path).replace(/\\/g, "/"),
      mime_type: String(req.file.mimetype || "application/octet-stream"),
      file_size: Number(req.file.size || 0),
      resource_file_data: resourceFileData,
      resource_file_durable: true,
      created_at: new Date().toISOString()
    };
    await db("learning_resources").insert(row);
    return res.status(201).json({ message: `${resourceType} assigned to ${learner.firstname} ${learner.family_name}.`, resource: serializeLearningResource(row, learner) });
  } catch (error) {
    if (req.file) deleteFileIfExists(req.file.path);
    return res.status(500).json({ message: "Unable to upload the learning resource.", detail: error.message });
  }
});

app.post("/api/learning-resources/:id/start", requireLogin, async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first();
    if (!user || String(user.role || "").toLowerCase() !== "student") return res.status(403).json({ message: "Student account access only." });
    const resource = await db("learning_resources").where({ id: String(req.params.id || ""), student_user_id: user.id }).first();
    if (!resource) return res.status(404).json({ message: "Assigned learning resource not found." });
    if (String(resource.status || "assigned") === "done") return res.status(409).json({ message: "This activity has already been submitted." });
    const startedAt = resource.started_at || new Date().toISOString();
    await db("learning_resources").where({ id: resource.id }).update({ status: "ongoing", started_at: startedAt });
    return res.json({ message: "Answering started. Your teacher adviser has been notified.", status: "ongoing", started_at: startedAt });
  } catch (error) {
    return res.status(500).json({ message: "Unable to start the activity.", detail: error.message });
  }
});

app.post("/api/learning-resources/:id/submit", requireLogin, learningResourceUpload.single("answer_file"), async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first();
    if (!user || String(user.role || "").toLowerCase() !== "student") {
      if (req.file) deleteFileIfExists(req.file.path);
      return res.status(403).json({ message: "Student account access only." });
    }
    const resource = await db("learning_resources").where({ id: String(req.params.id || ""), student_user_id: user.id }).first();
    if (!resource || !req.file) {
      if (req.file) deleteFileIfExists(req.file.path);
      return res.status(400).json({ message: "Select your completed Module/LAS answer file." });
    }
    if (resource.answer_stored_path) {
      const previous = path.resolve(__dirname, resource.answer_stored_path);
      if (previous.startsWith(path.resolve(LEARNING_RESOURCE_UPLOAD_DIR))) deleteFileIfExists(previous);
    }
    const submittedAt = new Date().toISOString();
    const answerFileData = await fs.promises.readFile(req.file.path);
    await db("learning_resources").where({ id: resource.id }).update({
      status: "done",
      started_at: resource.started_at || submittedAt,
      answer_original_name: path.basename(String(req.file.originalname || "student-answer")),
      answer_stored_path: path.relative(__dirname, req.file.path).replace(/\\/g, "/"),
      answer_mime_type: String(req.file.mimetype || "application/octet-stream"),
      answer_file_size: Number(req.file.size || 0),
      answer_file_data: answerFileData,
      answer_file_durable: true,
      submitted_at: submittedAt
    });
    return res.json({ message: "Answer uploaded successfully. Your teacher adviser has been notified that you are done.", status: "done", submitted_at: submittedAt });
  } catch (error) {
    if (req.file) deleteFileIfExists(req.file.path);
    return res.status(500).json({ message: "Unable to submit the answer file.", detail: error.message });
  }
});

app.put("/api/learning-resources/:id/final-grade", requireTeacher, async (req, res) => {
  try {
    const rawScore = String((req.body || {}).final_grade == null ? "" : (req.body || {}).final_grade).trim();
    const finalGrade = Number(rawScore);
    if (!rawScore || !Number.isFinite(finalGrade)) {
      return res.status(400).json({ message: "Enter a valid numeric score." });
    }
    let query = db("learning_resources").where({ id: String(req.params.id || "") });
    if (String(req.session.role || "").toLowerCase() !== "admin") query = query.andWhere({ teacher_user_id: req.session.userId });
    const resource = await query.first();
    if (!resource) return res.status(404).json({ message: "Learning resource not found for this teacher/adviser." });
    if (String(resource.status || "") !== "done") return res.status(409).json({ message: "A score can be entered only after the student submits the completed answer." });
    const gradedAt = new Date().toISOString();
    await db("learning_resources").where({ id: resource.id }).update({ final_grade: finalGrade, graded_at: gradedAt, graded_by_user_id: req.session.userId });
    return res.json({ message: `Score ${finalGrade} saved successfully.`, final_grade: finalGrade, graded_at: gradedAt });
  } catch (error) {
    return res.status(500).json({ message: "Unable to save the score.", detail: error.message });
  }
});

app.get("/api/learning-resources/:id/answer-file", requireLogin, async (req, res) => {
  try {
    const resource = await db("learning_resources").where({ id: String(req.params.id || "") }).first();
    const user = await db("users").where({ id: req.session.userId }).first();
    const role = String((user && user.role) || "").toLowerCase();
    const allowed = resource && (role === "admin" || (role === "teacher" && resource.teacher_user_id === user.id) || (role === "student" && resource.student_user_id === user.id));
    if (!allowed) return res.status(403).json({ message: "You do not have access to this submitted answer." });
    const absolutePath = path.resolve(__dirname, String(resource.answer_stored_path || ""));
    const uploadRoot = path.resolve(LEARNING_RESOURCE_UPLOAD_DIR);
    const diskFileAvailable = Boolean(resource.answer_stored_path) && absolutePath.startsWith(uploadRoot + path.sep) && fs.existsSync(absolutePath);
    const storedFileData = getStoredFileBuffer(resource.answer_file_data);
    if (!diskFileAvailable && !storedFileData) {
      return res.status(410).type("html").send('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Answer file unavailable</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:#f2f7f5;color:#123b58;font:16px Manrope,Arial,sans-serif}.notice{max-width:560px;padding:28px;border:1px solid #cfe0df;border-radius:18px;background:#fff;text-align:center;box-shadow:0 12px 32px rgba(16,47,73,.1)}h1{margin:0 0 10px;font-size:1.4rem}p{color:#607789;line-height:1.55}a{display:inline-block;margin-top:8px;padding:11px 16px;border-radius:10px;background:#176f98;color:#fff;font-weight:800;text-decoration:none}</style></head><body><main class="notice"><h1>Earlier answer file is unavailable</h1><p>This answer was submitted before durable file storage was enabled. Ask the student to upload the answer again. New submissions will remain available after future deployments.</p><a href="/learning-resources.html">Back to Learning Resources</a></main></body></html>');
    }
    const learner = await db("learners").where({ id: resource.learner_id }).first("learner_code");
    const trackingFilename = buildAnswerTrackingFilename(resource, learner);
    const safeTrackingFilename = trackingFilename.replace(/["\r\n]/g, "");
    const isDownload = String(req.query.mode || "preview") === "download";
    if (diskFileAvailable) {
      if (isDownload) return res.download(absolutePath, safeTrackingFilename);
      res.type(resource.answer_mime_type || "application/octet-stream");
      res.setHeader("Content-Disposition", `inline; filename="${safeTrackingFilename}"`);
      return res.sendFile(absolutePath);
    }
    res.type(resource.answer_mime_type || "application/octet-stream");
    res.setHeader("Content-Disposition", `${isDownload ? "attachment" : "inline"}; filename="${safeTrackingFilename}"`);
    res.setHeader("Content-Length", String(storedFileData.length));
    return res.send(storedFileData);
  } catch (error) {
    return res.status(500).json({ message: "Unable to open the submitted answer.", detail: error.message });
  }
});

app.put("/api/learning-resources/:id/resource-file", requireTeacher, learningResourceUpload.single("resource_file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ message: "Select the replacement learning resource file." });
    let query = db("learning_resources").where({ id: String(req.params.id || "") });
    if (String(req.session.role || "").toLowerCase() !== "admin") query = query.andWhere({ teacher_user_id: req.session.userId });
    const resource = await query.first();
    if (!resource) {
      deleteFileIfExists(req.file.path);
      return res.status(404).json({ message: "Learning resource not found for this teacher/adviser." });
    }
    const previousPath = path.resolve(__dirname, String(resource.stored_path || ""));
    const uploadRoot = path.resolve(LEARNING_RESOURCE_UPLOAD_DIR);
    if (previousPath.startsWith(uploadRoot + path.sep)) deleteFileIfExists(previousPath);
    const resourceFileData = await fs.promises.readFile(req.file.path);
    await db("learning_resources").where({ id: resource.id }).update({
      original_name: path.basename(String(req.file.originalname || "learning-resource")),
      stored_path: path.relative(__dirname, req.file.path).replace(/\\/g, "/"),
      mime_type: String(req.file.mimetype || "application/octet-stream"),
      file_size: Number(req.file.size || 0),
      resource_file_data: resourceFileData,
      resource_file_durable: true
    });
    return res.json({ message: "Learning resource file restored successfully." });
  } catch (error) {
    if (req.file) deleteFileIfExists(req.file.path);
    return res.status(500).json({ message: "Unable to restore the learning resource file.", detail: error.message });
  }
});

app.get("/api/learning-resources/:id/file", requireLogin, async (req, res) => {
  try {
    const resource = await db("learning_resources").where({ id: String(req.params.id || "") }).first();
    if (!resource) return res.status(404).json({ message: "Learning resource not found." });
    const user = await db("users").where({ id: req.session.userId }).first();
    const role = String((user && user.role) || "").toLowerCase();
    const allowed = role === "admin" || (role === "teacher" && resource.teacher_user_id === user.id) || (role === "student" && resource.student_user_id === user.id);
    if (!allowed) return res.status(403).json({ message: "You do not have access to this learning resource." });
    const absolutePath = path.resolve(__dirname, String(resource.stored_path || ""));
    const resourceRoot = path.resolve(LEARNING_RESOURCE_UPLOAD_DIR);
    const diskFileAvailable = Boolean(resource.stored_path) && absolutePath.startsWith(resourceRoot + path.sep) && fs.existsSync(absolutePath);
    const storedFileData = getStoredFileBuffer(resource.resource_file_data);
    if (!diskFileAvailable && !storedFileData) {
      return res.status(410).type("html").send('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Resource file unavailable</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:#f2f7f5;color:#123b58;font:16px Manrope,Arial,sans-serif}.notice{max-width:560px;padding:28px;border:1px solid #cfe0df;border-radius:18px;background:#fff;text-align:center;box-shadow:0 12px 32px rgba(16,47,73,.1)}h1{margin:0 0 10px;font-size:1.4rem}p{color:#607789;line-height:1.55}a{display:inline-block;margin-top:8px;padding:11px 16px;border-radius:10px;background:#176f98;color:#fff;font-weight:800;text-decoration:none}</style></head><body><main class="notice"><h1>Earlier resource file is unavailable</h1><p>This resource was uploaded before durable file storage was enabled. The teacher/adviser must restore the file once. New and restored files will remain available after future deployments.</p><a href="/learning-resources.html">Back to Learning Resources</a></main></body></html>');
    }
    const safeOriginalName = String(resource.original_name || "resource").replace(/["\r\n]/g, "");
    const isDownload = String(req.query.mode || "preview") === "download";
    if (diskFileAvailable) {
      if (isDownload) return res.download(absolutePath, safeOriginalName);
      res.type(resource.mime_type || "application/octet-stream");
      res.setHeader("Content-Disposition", `inline; filename="${safeOriginalName}"`);
      return res.sendFile(absolutePath);
    }
    res.type(resource.mime_type || "application/octet-stream");
    res.setHeader("Content-Disposition", `${isDownload ? "attachment" : "inline"}; filename="${safeOriginalName}"`);
    res.setHeader("Content-Length", String(storedFileData.length));
    return res.send(storedFileData);
  } catch (error) {
    return res.status(500).json({ message: "Unable to open the learning resource.", detail: error.message });
  }
});

app.delete("/api/learning-resources/:id", requireTeacher, async (req, res) => {
  try {
    let query = db("learning_resources").where({ id: String(req.params.id || "") });
    if (String(req.session.role || "").toLowerCase() !== "admin") query = query.andWhere({ teacher_user_id: req.session.userId });
    const resource = await query.first();
    if (!resource) return res.status(404).json({ message: "Learning resource not found." });
    await db("learning_resources").where({ id: resource.id }).del();
    const absolutePath = path.resolve(__dirname, String(resource.stored_path || ""));
    if (absolutePath.startsWith(path.resolve(LEARNING_RESOURCE_UPLOAD_DIR))) deleteFileIfExists(absolutePath);
    if (resource.answer_stored_path) {
      const answerPath = path.resolve(__dirname, resource.answer_stored_path);
      if (answerPath.startsWith(path.resolve(LEARNING_RESOURCE_UPLOAD_DIR))) deleteFileIfExists(answerPath);
    }
    return res.json({ message: "Learning resource removed." });
  } catch (error) {
    return res.status(500).json({ message: "Unable to remove the learning resource.", detail: error.message });
  }
});

function normalizeQuizAnswer(value) {
  return String(value == null ? "" : value).trim().toLocaleLowerCase("en-PH").replace(/\s+/g, " ");
}

function parseQuizJson(value, fallback) {
  try { return JSON.parse(String(value || "")); } catch (error) { return fallback; }
}

function serializeOnlineQuiz(quiz, attempt, learner) {
  return {
    id: quiz.id,
	school_year: quiz.school_year || getActiveSchoolYear(quiz.created_at),
    title: quiz.title,
    subject: quiz.subject || "",
    instructions: quiz.instructions || "",
    term: Number(quiz.term || 1),
    activity_number: Number(quiz.activity_number || 1),
    total_points: Number(quiz.total_points || 0),
    created_at: quiz.created_at,
    learner_id: quiz.learner_id,
    learner_lrn: learner ? learner.learner_code : "",
    learner_name: learner ? [learner.firstname, learner.middlename, learner.family_name].filter(Boolean).join(" ") : "",
    status: attempt ? String(attempt.status || "ongoing") : "assigned",
    started_at: attempt ? attempt.started_at : null,
    submitted_at: attempt ? attempt.submitted_at : null,
    score: attempt && attempt.score != null ? Number(attempt.score) : null,
    percentage: attempt && attempt.percentage != null ? Number(attempt.percentage) : null,
    take_url: `/quiz.html?id=${encodeURIComponent(quiz.id)}`
  };
}

app.post("/api/quizzes", requireTeacher, async (req, res) => {
  try {
    const body = req.body || {};
    const learnerId = String(body.learner_id || "").trim();
    const title = String(body.title || "").trim();
    const subject = String(body.subject || "").trim();
    const instructions = String(body.instructions || "").trim();
    const term = Number(body.term || 0);
    const activityNumber = Number(body.activity_number || 0);
    const rawQuestions = Array.isArray(body.questions) ? body.questions : [];
    if (!learnerId || !title || ![1, 2, 3].includes(term) || !Number.isInteger(activityNumber) || activityNumber < 1 || activityNumber > 100 || !rawQuestions.length || rawQuestions.length > 100) {
      return res.status(400).json({ message: "Student, quiz title, term, activity number, and at least one question are required." });
    }
    let learnerQuery = db("learners").where({ id: learnerId });
    if (String(req.session.role || "").toLowerCase() !== "admin") learnerQuery = learnerQuery.andWhere({ user_id: req.session.userId });
    const learner = await learnerQuery.first();
    if (!learner) return res.status(404).json({ message: "The selected learner is unavailable for this account." });
    const student = await db("users").where({ lrn: String(learner.learner_code || "").trim(), role: "student" }).first();
    if (!student) return res.status(409).json({ message: "The selected learner does not have a student account yet." });
    const questions = [];
    for (let index = 0; index < rawQuestions.length; index += 1) {
      const item = rawQuestions[index] || {};
      const type = String(item.type || "").trim();
      const prompt = String(item.prompt || "").trim();
      const points = Number(item.points || 1);
      let options = [];
      let correctAnswer = String(item.correct_answer || "").trim();
      if (!["multiple_choice", "identification", "true_false"].includes(type) || !prompt || prompt.length > 1500 || !Number.isInteger(points) || points < 1 || points > 100) {
        return res.status(400).json({ message: `Check question ${index + 1}: type, question text, and points are required.` });
      }
      if (type === "multiple_choice") {
        options = [...new Set((Array.isArray(item.options) ? item.options : []).map((value) => String(value || "").trim()).filter(Boolean))];
        if (options.length < 2 || options.length > 8 || !options.includes(correctAnswer)) return res.status(400).json({ message: `Question ${index + 1} needs 2–8 choices and a correct answer selected from them.` });
      } else if (type === "true_false") {
        correctAnswer = normalizeQuizAnswer(correctAnswer);
        options = ["True", "False"];
        if (!["true", "false"].includes(correctAnswer)) return res.status(400).json({ message: `Question ${index + 1} needs True or False as its correct answer.` });
      } else if (!correctAnswer) {
        return res.status(400).json({ message: `Question ${index + 1} needs at least one accepted identification answer.` });
      }
      questions.push({ id: crypto.randomUUID(), type, prompt, points, options, correctAnswer });
    }
    const quizId = crypto.randomUUID();
    const totalPoints = questions.reduce((sum, item) => sum + item.points, 0);
    const createdAt = new Date().toISOString();
    await db.transaction(async (trx) => {
      await trx("online_quizzes").insert({ id: quizId, school_year: getActiveSchoolYear(createdAt), teacher_user_id: req.session.userId, student_user_id: student.id, learner_id: learner.id, term, activity_number: activityNumber, title: title.slice(0, 220), subject: subject.slice(0, 120), instructions, total_points: totalPoints, created_at: createdAt });
      await trx("online_quiz_questions").insert(questions.map((item, index) => ({ id: item.id, quiz_id: quizId, question_order: index + 1, question_type: item.type, prompt: item.prompt, options_json: JSON.stringify(item.options), correct_answer: item.correctAnswer, points: item.points })));
    });
    const quiz = await db("online_quizzes").where({ id: quizId }).first();
    return res.status(201).json({ message: `Online quiz assigned to ${learner.firstname} ${learner.family_name}.`, quiz: serializeOnlineQuiz(quiz, null, learner) });
  } catch (error) {
    return res.status(500).json({ message: "Unable to create the online quiz.", detail: error.message });
  }
});

app.get("/api/quizzes", requireLogin, async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first();
    const role = String((user && user.role) || "").toLowerCase();
    let query = db("online_quizzes");
    if (role === "student") query = query.where({ student_user_id: user.id });
    else if (role === "teacher") query = query.where({ teacher_user_id: user.id });
    else if (role !== "admin") return res.status(403).json({ message: "Online quiz access is not available for this account." });
    const quizzes = await query.orderBy("created_at", "desc");
    const attempts = quizzes.length ? await db("online_quiz_attempts").whereIn("quiz_id", quizzes.map((item) => item.id)) : [];
    const learners = quizzes.length ? await db("learners").whereIn("id", [...new Set(quizzes.map((item) => item.learner_id))]) : [];
    const attemptByQuiz = new Map(attempts.map((item) => [String(item.quiz_id), item]));
    const learnerById = new Map(learners.map((item) => [String(item.id), item]));
    return res.json({ quizzes: quizzes.map((item) => serializeOnlineQuiz(item, attemptByQuiz.get(String(item.id)), learnerById.get(String(item.learner_id)))), role });
  } catch (error) {
    return res.status(500).json({ message: "Unable to load online quizzes.", detail: error.message });
  }
});

app.get("/api/quizzes/:id", requireLogin, async (req, res) => {
  try {
    const quiz = await db("online_quizzes").where({ id: String(req.params.id || "") }).first();
    const user = await db("users").where({ id: req.session.userId }).first();
    const role = String((user && user.role) || "").toLowerCase();
    const allowed = quiz && (role === "admin" || (role === "teacher" && quiz.teacher_user_id === user.id) || (role === "student" && quiz.student_user_id === user.id));
    if (!allowed) return res.status(403).json({ message: "You do not have access to this online quiz." });
    const questions = await db("online_quiz_questions").where({ quiz_id: quiz.id }).orderBy("question_order", "asc");
    const attempt = await db("online_quiz_attempts").where({ quiz_id: quiz.id, student_user_id: quiz.student_user_id }).first();
    const showAnswers = role !== "student" || (attempt && attempt.status === "submitted");
    const savedAnswers = parseQuizJson(attempt && attempt.answers_json, {});
    return res.json({
      quiz: serializeOnlineQuiz(quiz, attempt), role,
      questions: questions.map((item) => ({ id: item.id, order: Number(item.question_order), type: item.question_type, prompt: item.prompt, options: parseQuizJson(item.options_json, []), points: Number(item.points || 1), student_answer: savedAnswers[item.id] == null ? "" : savedAnswers[item.id], correct_answer: showAnswers ? item.correct_answer : undefined })),
      submitted: Boolean(attempt && attempt.status === "submitted")
    });
  } catch (error) {
    return res.status(500).json({ message: "Unable to open the online quiz.", detail: error.message });
  }
});

app.post("/api/quizzes/:id/start", requireLogin, async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first();
    if (!user || String(user.role || "").toLowerCase() !== "student") return res.status(403).json({ message: "Student account access only." });
    const quiz = await db("online_quizzes").where({ id: String(req.params.id || ""), student_user_id: user.id }).first();
    if (!quiz) return res.status(404).json({ message: "Assigned online quiz not found." });
    let attempt = await db("online_quiz_attempts").where({ quiz_id: quiz.id, student_user_id: user.id }).first();
    if (!attempt) {
      attempt = { id: crypto.randomUUID(), quiz_id: quiz.id, student_user_id: user.id, status: "ongoing", started_at: new Date().toISOString() };
      await db("online_quiz_attempts").insert(attempt);
    }
    return res.json({ status: attempt.status, started_at: attempt.started_at, submitted_at: attempt.submitted_at || null });
  } catch (error) {
    return res.status(500).json({ message: "Unable to start the online quiz.", detail: error.message });
  }
});

app.post("/api/quizzes/:id/submit", requireLogin, async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first();
    if (!user || String(user.role || "").toLowerCase() !== "student") return res.status(403).json({ message: "Student account access only." });
    const quiz = await db("online_quizzes").where({ id: String(req.params.id || ""), student_user_id: user.id }).first();
    if (!quiz) return res.status(404).json({ message: "Assigned online quiz not found." });
    const attempt = await db("online_quiz_attempts").where({ quiz_id: quiz.id, student_user_id: user.id }).first();
    if (attempt && attempt.status === "submitted") return res.status(409).json({ message: "This quiz has already been submitted." });
    const questions = await db("online_quiz_questions").where({ quiz_id: quiz.id }).orderBy("question_order", "asc");
    const answers = req.body && typeof req.body.answers === "object" && !Array.isArray(req.body.answers) ? req.body.answers : {};
    let score = 0;
    const cleanAnswers = {};
    for (const question of questions) {
      const answer = String(answers[question.id] == null ? "" : answers[question.id]).trim();
      cleanAnswers[question.id] = answer;
      const normalized = normalizeQuizAnswer(answer);
      const accepted = String(question.question_type) === "identification"
        ? String(question.correct_answer || "").split("|").map(normalizeQuizAnswer).filter(Boolean)
        : [normalizeQuizAnswer(question.correct_answer)];
      if (normalized && accepted.includes(normalized)) score += Number(question.points || 1);
    }
    const totalPoints = questions.reduce((sum, item) => sum + Number(item.points || 1), 0);
    const percentage = totalPoints ? Math.round((score / totalPoints) * 10000) / 100 : 0;
    const submittedAt = new Date().toISOString();
    if (attempt) await db("online_quiz_attempts").where({ id: attempt.id }).update({ status: "submitted", answers_json: JSON.stringify(cleanAnswers), score, total_points: totalPoints, percentage, submitted_at: submittedAt });
    else await db("online_quiz_attempts").insert({ id: crypto.randomUUID(), quiz_id: quiz.id, student_user_id: user.id, status: "submitted", answers_json: JSON.stringify(cleanAnswers), score, total_points: totalPoints, percentage, started_at: submittedAt, submitted_at: submittedAt });
    return res.json({ message: `Quiz submitted. Score: ${score}/${totalPoints} (${percentage}%).`, score, total_points: totalPoints, percentage, submitted_at: submittedAt });
  } catch (error) {
    return res.status(500).json({ message: "Unable to submit the online quiz.", detail: error.message });
  }
});

app.delete("/api/quizzes/:id", requireTeacher, async (req, res) => {
  try {
    let query = db("online_quizzes").where({ id: String(req.params.id || "") });
    if (String(req.session.role || "").toLowerCase() !== "admin") query = query.andWhere({ teacher_user_id: req.session.userId });
    const quiz = await query.first();
    if (!quiz) return res.status(404).json({ message: "Online quiz not found for this teacher/adviser." });
    await db.transaction(async (trx) => {
      await trx("online_quiz_attempts").where({ quiz_id: quiz.id }).del();
      await trx("online_quiz_questions").where({ quiz_id: quiz.id }).del();
      await trx("online_quizzes").where({ id: quiz.id }).del();
    });
    return res.json({ message: "Online quiz removed." });
  } catch (error) {
    return res.status(500).json({ message: "Unable to remove the online quiz.", detail: error.message });
  }
});

app.get("/api/student/profile", requireLogin, async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first();
    if (!user || String(user.role || "").toLowerCase() !== "student") return res.status(403).json({ message: "Student account access only." });
    const assignedResources = await db("learning_resources")
      .where({ student_user_id: user.id })
      .select("id", "term", "module_number", "title", "resource_type", "status", "submitted_at", "started_at", "created_at", "subject", "description", "final_grade", "graded_at")
      .orderBy([{ column: "term", order: "asc" }, { column: "module_number", order: "asc" }]);
    const modules = assignedResources.map((resource) => ({
      id: resource.id,
      term: Number(resource.term || 1),
      module_no: Number(resource.module_number || 1),
      module_title: resource.title,
      resource_type: resource.resource_type,
      status: resource.status === "done" ? "answered" : resource.status === "ongoing" ? "ongoing" : "not_answered",
      answered_at: resource.submitted_at || null,
      started_at: resource.started_at || null,
      assigned_at: resource.created_at || null,
      subject: resource.subject || "",
      description: resource.description || "",
      final_grade: resource.final_grade == null ? null : Number(resource.final_grade),
      graded_at: resource.graded_at || null
    }));
    const attendance = await db("student_attendance").where({ student_user_id: user.id }).orderBy("school_year", "desc");
    const learnerHistory = await db("learners")
      .where({ learner_code: String(user.lrn || "").trim() })
      .orderBy([{ column: "date_started", order: "desc" }, { column: "created_at", order: "desc" }]);
    const learner = learnerHistory[0] || null;
    const schoolYearFromDate = (value) => {
      const date = new Date(value || "");
      if (Number.isNaN(date.getTime())) return "Not specified";
      const year = date.getFullYear();
      return `${year}-${year + 1}`;
    };
    const enrollment = learnerHistory.map((record, index) => ({
      id: record.id,
      school_year: record.school_year || schoolYearFromDate(record.date_started),
      grade: record.grade || "",
      district: record.district || "",
      school: record.school || "",
      school_address: record.school_address || "",
      modality: record.modality || "Modular Distance Learning",
      type_of_instruction: record.type_of_instruction || "",
      date_started: record.date_started || record.created_at || null,
      teacher_adviser: record.teacher_adviser || "",
      status: index === 0 ? "Current" : "Previous"
    }));
    const schedule = assignedResources.map((resource) => ({
      id: resource.id,
      term: Number(resource.term || 1),
      module_number: Number(resource.module_number || 1),
      resource_type: resource.resource_type,
      title: resource.title,
      subject: resource.subject || "General",
      assigned_at: resource.created_at || null,
      started_at: resource.started_at || null,
      submitted_at: resource.submitted_at || null,
      status: resource.status || "assigned"
    }));
    const grades = learner ? [
      { term: "Term 1 Grade", grade: learner.first_grading_grade, descriptor: learner.first_grading_verbal || "", interpretation: learner.first_grading_interpretation || "" },
      { term: "Term 2 Grade", grade: learner.second_quarter_grade, descriptor: learner.second_quarter_verbal || "", interpretation: learner.second_quarter_interpretation || "" },
      { term: "Term 3 Grade", grade: learner.third_quarter_grade, descriptor: learner.third_quarter_verbal || "", interpretation: learner.third_quarter_interpretation || "" }
    ] : [];
    const moduleFinalGrades = assignedResources.map((resource) => Number(resource.final_grade)).filter((grade) => Number.isFinite(grade));
    if (moduleFinalGrades.length) {
      const finalModuleAverage = Math.round((moduleFinalGrades.reduce((sum, grade) => sum + grade, 0) / moduleFinalGrades.length) * 10) / 10;
      grades.push({ term: "Module Score Average", grade: finalModuleAverage, descriptor: `${moduleFinalGrades.length} scored completed ${moduleFinalGrades.length === 1 ? "activity" : "activities"}`, interpretation: "Teacher-entered Module/LAS scores" });
    }
    const assignedQuizzes = await db("online_quizzes")
      .where({ student_user_id: user.id })
      .orderBy([{ column: "term", order: "asc" }, { column: "activity_number", order: "asc" }]);
    const quizAttempts = assignedQuizzes.length
      ? await db("online_quiz_attempts").where({ student_user_id: user.id }).whereIn("quiz_id", assignedQuizzes.map((quiz) => quiz.id))
      : [];
    const attemptByQuiz = new Map(quizAttempts.map((attempt) => [String(attempt.quiz_id), attempt]));
    const quizzes = assignedQuizzes.map((quiz) => {
      const attempt = attemptByQuiz.get(String(quiz.id));
      return {
        id: quiz.id,
		school_year: quiz.school_year || getActiveSchoolYear(quiz.created_at),
        term: Number(quiz.term || 1),
        activity_number: Number(quiz.activity_number || 1),
        title: quiz.title,
        subject: quiz.subject || "General",
        total_points: Number(quiz.total_points || 0),
        status: attempt ? String(attempt.status || "ongoing") : "assigned",
        score: attempt && attempt.score != null ? Number(attempt.score) : null,
        percentage: attempt && attempt.percentage != null ? Number(attempt.percentage) : null,
        started_at: attempt ? attempt.started_at || null : null,
        submitted_at: attempt ? attempt.submitted_at || null : null
      };
    });
    const anecdotal = learnerHistory.flatMap((record) => {
      const entries = [
        ["Teacher intervention", record.intervention],
        ["Phil-IRI result", record.phil_iri_result],
        ["RMA result", record.rma_result],
        ["CRLA result", record.ellna_result],
        ["Academic recovery and reintegration", record.academic_recovery_reintegration],
        ["Parent and community engagement", record.parent_community_engagement]
      ];
      return entries.filter((entry) => String(entry[1] || "").trim()).map((entry) => ({
        category: entry[0],
        note: String(entry[1]).trim(),
        recorded_at: record.updated_at || record.created_at || null,
        recorded_by: record.teacher_adviser || "Teacher adviser"
      }));
    });
    return res.json({
      user: sanitizeUser(user),
      adviser: (learner && learner.teacher_adviser) || "",
      enrollment,
      schedule,
      modules,
      quizzes,
      grades,
      attendance,
      prospectus: schedule,
      anecdotal
    });
  } catch (error) {
    return res.status(500).json({ message: "Failed to load student profile.", detail: error.message });
  }
});

const profileImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const accepted = new Set(["image/jpeg", "image/png", "image/webp"]);
    const valid = accepted.has(file.mimetype);
    cb(valid ? null : new Error("Upload a JPG, PNG, or WEBP image."), valid);
  }
});

app.get("/api/profile-images/:userId", requireLogin, async (req, res) => {
  try {
    res.setHeader("Cache-Control", "private, no-store, max-age=0");
    const user = await db("users").where({ id: String(req.params.userId || "") }).first("profile_image_data", "profile_image_mime_type");
    const image = user && getStoredFileBuffer(user.profile_image_data);
    if (!image) return res.status(404).send("Profile picture not found.");
    res.setHeader("Content-Type", String(user.profile_image_mime_type || "image/jpeg"));
    return res.send(image);
  } catch (error) {
    return res.status(500).send("Unable to load profile picture.");
  }
});

app.post("/api/account/profile-image", requireLogin, profileImageUpload.single("profileImage"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ message: "Select a profile image to upload." });
    const user = await db("users").where({ id: req.session.userId }).first();
    if (!user) return res.status(404).json({ message: "Account not found." });
    const updatedAt = new Date().toISOString();
    const profileImage = `/api/profile-images/${encodeURIComponent(user.id)}?v=${encodeURIComponent(updatedAt)}`;
    await db("users").where({ id: user.id }).update({ profile_image: profileImage, profile_image_data: req.file.buffer, profile_image_mime_type: req.file.mimetype, updated_at: updatedAt });
    return res.json({ message: "Profile picture updated successfully.", user: sanitizeUser(await db("users").where({ id: user.id }).first()) });
  } catch (error) {
    return res.status(500).json({ message: "Failed to upload profile picture.", detail: error.message });
  }
});

app.put("/api/student/profile", requireLogin, async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first();
    if (!user || String(user.role || "").toLowerCase() !== "student") return res.status(403).json({ message: "Student account access only." });
    const allowed = ["firstname", "lastname", "middlename", "extension_name", "gender", "birth_date", "current_residence", "religion", "mother_tongue", "ethnicity", "mothers_maiden_name", "fathers_name", "guardian_name", "guardian_contact"];
    const changes = { updated_at: new Date().toISOString() };
    allowed.forEach((key) => { if (Object.prototype.hasOwnProperty.call(req.body || {}, key)) changes[key] = String(req.body[key] || "").trim(); });
    if (!changes.firstname || !changes.lastname) return res.status(400).json({ message: "First name and last name are required." });
    await db("users").where({ id: user.id }).update(changes);
    return res.json({ message: "Profile updated.", user: sanitizeUser(await db("users").where({ id: user.id }).first()) });
  } catch (error) {
    return res.status(500).json({ message: "Failed to update profile.", detail: error.message });
  }
});

app.post("/api/student/profile-image", requireLogin, profileImageUpload.single("profileImage"), async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first();
    if (!user || String(user.role || "").toLowerCase() !== "student") return res.status(403).json({ message: "Student account access only." });
    if (!req.file) return res.status(400).json({ message: "Select an image to upload." });
    const updatedAt = new Date().toISOString();
    const profileImage = `/api/profile-images/${encodeURIComponent(user.id)}?v=${encodeURIComponent(updatedAt)}`;
    await db("users").where({ id: user.id }).update({ profile_image: profileImage, profile_image_data: req.file.buffer, profile_image_mime_type: req.file.mimetype, updated_at: updatedAt });
    return res.json({ message: "Profile image updated.", profile_image: profileImage });
  } catch (error) {
    return res.status(500).json({ message: "Failed to upload profile image.", detail: error.message });
  }
});

app.post("/api/student/reset-password", requireLogin, async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first();
    if (!user || String(user.role || "").toLowerCase() !== "student") return res.status(403).json({ message: "Student account access only." });
    const currentPassword = String((req.body || {}).currentPassword || "");
    const newPassword = String((req.body || {}).newPassword || "");
    if (!(await bcrypt.compare(currentPassword, user.password_hash))) return res.status(400).json({ message: "Current password is incorrect." });
    if (!isStrongPassword(newPassword)) return res.status(400).json({ message: "New password must have 8+ characters with uppercase, lowercase, number, and special character." });
    await db("users").where({ id: user.id }).update({ password_hash: await bcrypt.hash(newPassword, 12), updated_at: new Date().toISOString() });
    return res.json({ message: "Password reset successfully." });
  } catch (error) {
    return res.status(500).json({ message: "Failed to reset password.", detail: error.message });
  }
});

app.get("/api/admin/student-monitoring", requireStudentMonitoringAccess, async (req, res) => {
  try {
    let students = await db("users").where({ role: "student", approved: true }).select("*").orderBy(["district", "school", "lastname", "firstname"]);
    if (String(req.session.role || "").toLowerCase() === "teacher") {
      const [adviserLearners, teacherResources] = await Promise.all([
        db("learners").where({ adviser_user_id: req.session.userId }).select("learner_code"),
        db("learning_resources").where({ teacher_user_id: req.session.userId }).select("student_user_id")
      ]);
      const adviserLrns = new Set(adviserLearners.map((learner) => String(learner.learner_code || "").trim()).filter(Boolean));
      const resourceStudentIds = new Set(teacherResources.map((resource) => String(resource.student_user_id || "")).filter(Boolean));
      students = students.filter((student) => adviserLrns.has(String(student.lrn || "").trim()) || resourceStudentIds.has(String(student.id)));
    } else if (String(req.session.role || "").toLowerCase() === "principal") {
      students = students.filter((student) => String(student.district || "") === String(req.schoolStaffUser.district || "") && String(student.school || "") === String(req.schoolStaffUser.school || ""));
    } else if (String(req.session.role || "").toLowerCase() === "supervisor") {
      students = students.filter((student) => String(student.district || "") === String(req.schoolStaffUser.district || ""));
    }
    const studentIds = students.map((student) => student.id);
    const lrns = students.map((student) => String(student.lrn || "").trim()).filter(Boolean);
    const progressRows = studentIds.length ? await db("student_module_progress").whereIn("student_user_id", studentIds).select("student_user_id", "status") : [];
    const resourceRows = studentIds.length ? await db("learning_resources").whereIn("student_user_id", studentIds).select("student_user_id", "status") : [];
    const learnerRows = lrns.length ? await db("learners").whereIn("learner_code", lrns).select("learner_code", "grade", "first_grading_grade", "second_quarter_grade", "third_quarter_grade", "fourth_quarter_grade") : [];
    const teachers = await db("users").where({ approved: true }).whereIn("role", ["teacher", "supervisor"]).select("firstname", "lastname", "email", "district", "school", "role");
    const progress = new Map();
    progressRows.forEach((row) => { const key = String(row.student_user_id); const item = progress.get(key) || { answered: 0 }; if (String(row.status) === "answered") item.answered += 1; progress.set(key, item); });
    const resourceProgress = new Map();
    resourceRows.forEach((row) => {
      const key = String(row.student_user_id);
      const item = resourceProgress.get(key) || { total: 0, assigned: 0, ongoing: 0, done: 0 };
      const status = String(row.status || "assigned").toLowerCase();
      item.total += 1;
      if (status === "ongoing") item.ongoing += 1;
      else if (status === "done") item.done += 1;
      else item.assigned += 1;
      resourceProgress.set(key, item);
    });
    const learnersByLrn = new Map(learnerRows.map((row) => [String(row.learner_code || "").trim(), row]));
    const teacherBySchool = new Map();
    teachers.forEach((teacher) => { const key = `${teacher.district || ""}|${teacher.school || ""}`.toLowerCase(); if (!teacherBySchool.has(key)) teacherBySchool.set(key, teacher); });
    const records = students.map((student) => {
      const legacyModule = progress.get(String(student.id)) || { answered: 0 };
      const assignedResources = resourceProgress.get(String(student.id));
      const module = assignedResources || { total: 10, assigned: Math.max(0, 10 - legacyModule.answered), ongoing: 0, done: legacyModule.answered };
      const learner = learnersByLrn.get(String(student.lrn || "").trim()) || {};
      const grades = [learner.first_grading_grade, learner.second_quarter_grade, learner.third_quarter_grade, learner.fourth_quarter_grade].map(Number).filter((grade) => Number.isFinite(grade) && grade > 0);
      const averageGrade = grades.length ? Math.round((grades.reduce((sum, grade) => sum + grade, 0) / grades.length) * 10) / 10 : null;
      const progressTarget = module.total >= 9 ? 3 : (module.total >= 2 ? 2 : 1);
      const completedAll = module.total > 0 && module.done === module.total;
      const onTrack = module.ongoing > 0 || completedAll || module.done >= progressTarget;
      const reasons = [];
      if (module.done === 0 && module.ongoing === 0) reasons.push("No answered modules");
      if (averageGrade !== null && averageGrade < 75) reasons.push("Failing grade");
      const teacher = teacherBySchool.get(`${student.district || ""}|${student.school || ""}`.toLowerCase()) || null;
      const learningStatus = module.ongoing > 0 ? "ongoing" : (completedAll ? "done" : (module.done > 0 ? "started" : "not_started"));
      return { id: student.id, name: [student.firstname, student.middlename, student.lastname].filter(Boolean).join(" "), lrn: student.lrn || "", district: student.district || "", school: student.school || "", gradeLevel: learner.grade || "", answeredModules: module.done, ongoingModules: module.ongoing, totalModules: module.total, progressPercent: module.total ? Math.round((module.done / module.total) * 100) : 0, progressTarget, onTrack, learningStatus, averageGrade, urgent: !onTrack && reasons.length > 0, alertReasons: reasons, studentEmail: student.email || "", studentContact: student.guardian_contact || "", presence: getStudentPresence(student), teacher: teacher ? { name: [teacher.firstname, teacher.lastname].filter(Boolean).join(" "), email: teacher.email || "", role: teacher.role } : null };
    });
    const districtSummary = Array.from(records.reduce((map, record) => { const item = map.get(record.district) || { district: record.district || "Unassigned", students: 0, urgent: 0 }; item.students += 1; if (record.urgent) item.urgent += 1; map.set(record.district, item); return map; }, new Map()).values());
    const viewerRole = String(req.session.role || "").toLowerCase();
    return res.json({
      records,
      districtSummary,
      scope: viewerRole === "principal" ? "school" : viewerRole === "teacher" ? "adviser" : viewerRole === "supervisor" ? "district" : "division",
      scope_label: viewerRole === "principal" ? String(req.schoolStaffUser.school || "Assigned School") : viewerRole === "teacher" ? "Advisory Students" : viewerRole === "supervisor" ? String(req.schoolStaffUser.district || "Assigned District") : "All Districts",
      totals: { students: records.length, online: records.filter((record) => record.presence.online).length, urgent: records.filter((record) => record.urgent).length, noModules: records.filter((record) => record.answeredModules === 0 && record.ongoingModules === 0).length, failing: records.filter((record) => record.averageGrade !== null && record.averageGrade < 75).length }
    });
  } catch (error) {
    return res.status(500).json({ message: "Failed to load student monitoring dashboard.", detail: error.message });
  }
});

app.get("/api/admin/modular-tracking-summary", requireStudentMonitoringAccess, async (req, res) => {
  try {
    let [students, resources] = await Promise.all([
      db("users").where({ role: "student", approved: true }).select("id", "firstname", "middlename", "lastname", "lrn", "district", "school", "last_seen_at", "active_session_id"),
      db("learning_resources").select("id", "student_user_id", "term", "module_number", "title", "status", "created_at", "started_at", "submitted_at").orderBy("created_at", "desc")
    ]);
    if (String(req.session.role || "").toLowerCase() === "teacher") {
      const [adviserLearners, teacherResources] = await Promise.all([
        db("learners").where({ adviser_user_id: req.session.userId }).select("learner_code"),
        db("learning_resources").where({ teacher_user_id: req.session.userId }).select("id", "student_user_id", "term", "module_number", "title", "status", "created_at", "started_at", "submitted_at").orderBy("created_at", "desc")
      ]);
      const adviserLrns = new Set(adviserLearners.map((learner) => String(learner.learner_code || "").trim()).filter(Boolean));
      const resourceStudentIds = new Set(teacherResources.map((resource) => String(resource.student_user_id || "")).filter(Boolean));
      students = students.filter((student) => adviserLrns.has(String(student.lrn || "").trim()) || resourceStudentIds.has(String(student.id)));
      const allowedStudentIds = new Set(students.map((student) => String(student.id)));
      resources = teacherResources.filter((resource) => allowedStudentIds.has(String(resource.student_user_id)));
    } else if (String(req.session.role || "").toLowerCase() === "principal") {
      students = students.filter((student) => String(student.district || "") === String(req.schoolStaffUser.district || "") && String(student.school || "") === String(req.schoolStaffUser.school || ""));
      const allowedStudentIds = new Set(students.map((student) => String(student.id)));
      resources = resources.filter((resource) => allowedStudentIds.has(String(resource.student_user_id)));
    } else if (String(req.session.role || "").toLowerCase() === "supervisor") {
      students = students.filter((student) => String(student.district || "") === String(req.schoolStaffUser.district || ""));
      const allowedStudentIds = new Set(students.map((student) => String(student.id)));
      resources = resources.filter((resource) => allowedStudentIds.has(String(resource.student_user_id)));
    }
    const studentById = new Map(students.map((student) => [String(student.id), student]));
    const summarize = (term) => {
      const scoped = term ? resources.filter((resource) => Number(resource.term || 1) === term) : resources;
      const assigned = scoped.filter((resource) => String(resource.status || "assigned") === "assigned").length;
      const ongoing = scoped.filter((resource) => String(resource.status || "") === "ongoing").length;
      const completed = scoped.filter((resource) => String(resource.status || "") === "done").length;
      const participating = new Set(scoped.map((resource) => String(resource.student_user_id))).size;
      const studentsWithProgress = new Set(scoped.filter((resource) => ["ongoing", "done"].includes(String(resource.status || ""))).map((resource) => String(resource.student_user_id)));
      const studentsWithAssigned = new Set(scoped.filter((resource) => String(resource.status || "assigned") === "assigned").map((resource) => String(resource.student_user_id)));
      const needsFollowUp = Array.from(studentsWithAssigned).filter((id) => !studentsWithProgress.has(id)).length;
      return { total: scoped.length, assigned, ongoing, completed, participating, needsFollowUp, completionRate: scoped.length ? Math.round((completed / scoped.length) * 1000) / 10 : 0 };
    };
    const activity = resources.slice(0, 12).map((resource) => {
      const student = studentById.get(String(resource.student_user_id)) || {};
      return {
        id: resource.id,
        student: [student.firstname, student.middlename, student.lastname].filter(Boolean).join(" ") || "Student",
        lrn: student.lrn || "",
        school: student.school || "",
        term: Number(resource.term || 1),
        moduleNumber: Number(resource.module_number || 1),
        title: resource.title || "Module",
        status: resource.status || "assigned",
        completedAt: resource.submitted_at || null,
        activityAt: resource.submitted_at || resource.started_at || resource.created_at
      };
    });
    const studentContainers = students.map((student) => {
      const studentResources = resources.filter((resource) => String(resource.student_user_id) === String(student.id));
      const summarizeResources = (items) => ({
        total: items.length,
        assigned: items.filter((item) => String(item.status || "assigned") === "assigned").length,
        ongoing: items.filter((item) => String(item.status || "") === "ongoing").length,
        completed: items.filter((item) => String(item.status || "") === "done").length,
        completionRate: items.length ? Math.round((items.filter((item) => String(item.status || "") === "done").length / items.length) * 1000) / 10 : 0
      });
      return {
        id: student.id,
        name: [student.firstname, student.middlename, student.lastname].filter(Boolean).join(" ") || "Student",
        lrn: student.lrn || "",
        district: student.district || "",
        school: student.school || "",
        presence: getStudentPresence(student),
        all: summarizeResources(studentResources),
        terms: { 1: summarizeResources(studentResources.filter((item) => Number(item.term || 1) === 1)), 2: summarizeResources(studentResources.filter((item) => Number(item.term || 1) === 2)), 3: summarizeResources(studentResources.filter((item) => Number(item.term || 1) === 3)) },
        activities: studentResources.map((resource) => ({ id: resource.id, term: Number(resource.term || 1), moduleNumber: Number(resource.module_number || 1), title: resource.title || "Module", status: resource.status || "assigned", completedAt: resource.submitted_at || null, activityAt: resource.submitted_at || resource.started_at || resource.created_at }))
      };
    });
    return res.json({ all: summarize(0), terms: { 1: summarize(1), 2: summarize(2), 3: summarize(3) }, activity, students: studentContainers });
  } catch (error) {
    return res.status(500).json({ message: "Failed to load modular learning tracker.", detail: error.message });
  }
});

// Treat the API base URL as a friendly entry point. Hostinger preview links or
// saved browser bookmarks may open /api directly, which should lead users back
// to the website instead of displaying the JSON 404 fallback.
app.get(["/api", "/api/"], (req, res) => {
  return res.redirect(302, "/");
});

app.get("/api/health", async (req, res) => {
  try {
    await db.raw("SELECT 1");
    return res.json({ status: "ok", database: "connected", registration: { active: activeRegistrations, queued: registrationQueue.length, capacity: REGISTRATION_MAX_IN_FLIGHT }, time: new Date().toISOString() });
  } catch (error) {
    return res.status(503).json({ status: "unavailable", database: "disconnected" });
  }
});

function isAdviserChatAccount(user) {
  const role = String((user && user.role) || "").trim().toLowerCase();
  const position = String((user && user.position) || "").trim().toLowerCase();
  return role === "teacher" || role === "adviser" || position === "adviser" || position === "teacher adviser" || position === "class adviser";
}

async function resolveChatRelationship(currentUser, contactUserId) {
  const role = String((currentUser && currentUser.role) || "").toLowerCase();
  const contactId = String(contactUserId || "").trim();
  if (!contactId) return null;
  if (role === "admin") {
    const contact = await db("users").where({ id: contactId, approved: true }).whereIn("role", ["teacher", "student", "principal", "supervisor"]).first("id", "firstname", "middlename", "lastname", "role", "lrn", "last_seen_at", "active_session_id");
    return contact ? { adviserUserId: currentUser.id, studentUserId: contact.id, contact } : null;
  }
  const administrator = await db("users").where({ role: "admin" }).orderBy("created_at", "asc").first("id", "firstname", "middlename", "lastname", "role", "last_seen_at", "active_session_id");
  if (administrator && String(administrator.id) === contactId) {
    return { adviserUserId: administrator.id, studentUserId: currentUser.id, contact: administrator };
  }
  if (isAdviserChatAccount(currentUser)) {
    const student = await db("users as s")
      .join("learners as l", "l.learner_code", "s.lrn")
      .where({ "s.id": contactId, "s.role": "student", "l.adviser_user_id": currentUser.id })
      .first("s.id", "s.firstname", "s.middlename", "s.lastname", "s.lrn", "l.id as learner_id");
    return student ? { adviserUserId: currentUser.id, studentUserId: student.id, contact: student } : null;
  }
  if (role === "student") {
    const adviser = await db("learners as l")
      .join("users as a", "a.id", "l.adviser_user_id")
      .where({ "l.learner_code": String(currentUser.lrn || "").trim(), "a.id": contactId })
      .first("a.id", "a.firstname", "a.middlename", "a.lastname", "a.role", "l.id as learner_id");
    return adviser ? { adviserUserId: adviser.id, studentUserId: currentUser.id, contact: adviser } : null;
  }
  return null;
}

function chatHistoryContactId(adviserUserId, studentUserId) {
  return `history:${adviserUserId}:${studentUserId}`;
}

function parseChatHistoryContactId(value) {
  const match = String(value || "").match(/^history:([^:]+):([^:]+)$/);
  return match ? { adviserUserId: match[1], studentUserId: match[2] } : null;
}

function chatDisplayName(user) {
  return [user && user.firstname, user && user.middlename, user && user.lastname].filter(Boolean).join(" ") || "User";
}

function chatRoleLabel(role) {
  const value = String(role || "").toLowerCase();
  if (value === "admin") return "System Administrator";
  if (value === "teacher" || value === "adviser") return "Teacher";
  if (value === "student") return "Student";
  if (value === "principal") return "School Principal";
  if (value === "supervisor") return "District Supervisor";
  return value || "User";
}

app.get("/api/chat/contacts", requireLogin, async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first();
    const role = String((user && user.role) || "").toLowerCase();
    let contacts = [];
    const adviserAccount = isAdviserChatAccount(user);
    if (role === "admin") {
      contacts = await db("users").where({ approved: true }).whereIn("role", ["teacher", "student", "principal", "supervisor"]).whereNot({ id: user.id }).select("id", "firstname", "middlename", "lastname", "role", "lrn", "last_seen_at", "active_session_id").orderBy([{ column: "lastname", order: "asc" }, { column: "firstname", order: "asc" }]);
    } else if (adviserAccount) {
      contacts = await db("users as s")
        .join("learners as l", "l.learner_code", "s.lrn")
        .where({ "l.adviser_user_id": user.id, "s.role": "student" })
        .distinct("s.id", "s.firstname", "s.middlename", "s.lastname", "s.role", "s.lrn", "s.last_seen_at", "s.active_session_id")
        .orderBy([{ column: "s.lastname", order: "asc" }, { column: "s.firstname", order: "asc" }]);
    } else if (role === "student") {
      contacts = await db("learners as l")
        .join("users as a", "a.id", "l.adviser_user_id")
        .where({ "l.learner_code": String(user.lrn || "").trim() })
        .distinct("a.id", "a.firstname", "a.middlename", "a.lastname", "a.role", "a.last_seen_at", "a.active_session_id")
        .orderBy("a.lastname", "asc");
    } else if (role === "principal" || role === "supervisor") {
      contacts = [];
    } else {
      return res.json({ role, contacts: [] });
    }
    if (role !== "admin") {
      const administrator = await db("users").where({ role: "admin" }).orderBy("created_at", "asc").first("id", "firstname", "middlename", "lastname", "role", "last_seen_at", "active_session_id");
      if (administrator && !contacts.some((contact) => String(contact.id) === String(administrator.id))) contacts.unshift(administrator);
    }
    const contactIds = contacts.map((contact) => contact.id);
    const unreadRows = contactIds.length ? await db("adviser_student_messages")
      .whereNull("read_at")
      .whereNot({ sender_user_id: user.id })
      .where((query) => query.where({ adviser_user_id: user.id }).whereIn("student_user_id", contactIds).orWhere((nested) => nested.where({ student_user_id: user.id }).whereIn("adviser_user_id", contactIds)))
      .select("adviser_user_id", "student_user_id") : [];
    const unread = unreadRows.reduce((counts, row) => {
      const id = String(row.adviser_user_id) === String(user.id) ? row.student_user_id : row.adviser_user_id;
      counts[id] = Number(counts[id] || 0) + 1;
      return counts;
    }, {});
    const recentRows = contactIds.length ? await db("adviser_student_messages")
      .where((query) => query.where({ adviser_user_id: user.id }).whereIn("student_user_id", contactIds).orWhere((nested) => nested.where({ student_user_id: user.id }).whereIn("adviser_user_id", contactIds)))
      .orderBy("created_at", "desc")
      .select("adviser_user_id", "student_user_id", "message", "created_at", "read_at") : [];
    const recentByContact = new Map();
    recentRows.forEach((row) => {
      const id = String(row.adviser_user_id) === String(user.id) ? row.student_user_id : row.adviser_user_id;
      if (!recentByContact.has(String(id))) recentByContact.set(String(id), row);
    });
    const directContacts = contacts.map((contact) => {
      const recent = recentByContact.get(String(contact.id));
      return { id: contact.id, name: chatDisplayName(contact), role: chatRoleLabel(contact.role), lrn: contact.lrn || "", online: getStudentPresence(contact).online, unread: Number(unread[contact.id] || 0), mode: "direct", last_message: recent ? recent.message : "", last_message_at: recent ? recent.created_at : null };
    });
    let history = [];
    if (role === "admin") {
      const pairs = await db("adviser_student_messages")
        .whereNot({ adviser_user_id: user.id }).whereNot({ student_user_id: user.id })
        .select("adviser_user_id as adviserUserId", "student_user_id as studentUserId")
        .count({ messageCount: "id" }).max({ lastMessageAt: "created_at" })
        .groupBy("adviser_user_id", "student_user_id").orderBy("lastMessageAt", "desc");
      const participantIds = [...new Set(pairs.flatMap((pair) => [pair.adviserUserId, pair.studentUserId]))];
      const participants = participantIds.length ? await db("users").whereIn("id", participantIds).select("id", "firstname", "middlename", "lastname", "role") : [];
      const userById = new Map(participants.map((participant) => [String(participant.id), participant]));
      history = pairs.map((pair) => {
        const adviser = userById.get(String(pair.adviserUserId)); const student = userById.get(String(pair.studentUserId));
        return { id: chatHistoryContactId(pair.adviserUserId, pair.studentUserId), name: `${chatDisplayName(adviser)} ↔ ${chatDisplayName(student)}`, role: "Chat History", online: false, unread: 0, mode: "history", message_count: Number(pair.messageCount || 0), last_message_at: pair.lastMessageAt };
      });
    }
    return res.json({ role: adviserAccount ? "adviser" : role, contacts: [...directContacts, ...history] });
  } catch (error) {
    return res.status(500).json({ message: "Unable to load chat contacts.", detail: error.message });
  }
});

app.get("/api/chat/messages/:contactUserId", requireLogin, async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first();
    const historyPair = parseChatHistoryContactId(req.params.contactUserId);
    const historyView = String(user.role || "").toLowerCase() === "admin" && historyPair;
    const relationship = historyView ? historyPair : await resolveChatRelationship(user, req.params.contactUserId);
    if (!relationship) return res.status(403).json({ message: "This conversation is not available for your account." });
    const messages = await db("adviser_student_messages")
      .where({ adviser_user_id: relationship.adviserUserId, student_user_id: relationship.studentUserId })
      .orderBy("created_at", "desc").orderBy("id", "desc").limit(300);
    messages.reverse(); // Show the latest messages in chronological order.
    const senderIds = [...new Set(messages.map((message) => message.sender_user_id))];
    const senders = senderIds.length ? await db("users").whereIn("id", senderIds).select("id", "firstname", "middlename", "lastname", "role") : [];
    const senderById = new Map(senders.map((sender) => [String(sender.id), sender]));
    return res.json({ readOnly: Boolean(historyView), messages: messages.map((message) => { const sender = senderById.get(String(message.sender_user_id)); return { id: message.id, message: message.message, created_at: message.created_at, read_at: message.read_at || null, mine: !historyView && message.sender_user_id === user.id, sender_name: chatDisplayName(sender), sender_role: chatRoleLabel(sender && sender.role) }; }) });
  } catch (error) {
    return res.status(500).json({ message: "Unable to load chat messages.", detail: error.message });
  }
});

app.post("/api/chat/messages/:contactUserId", requireLogin, async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first();
    if (parseChatHistoryContactId(req.params.contactUserId)) return res.status(403).json({ message: "Chat history is read-only." });
    const relationship = await resolveChatRelationship(user, req.params.contactUserId);
    if (!relationship) return res.status(403).json({ message: "This conversation is not available for your account." });
    const message = String((req.body || {}).message || "").trim();
    if (!message) return res.status(400).json({ message: "Enter a message." });
    if (message.length > 2000) return res.status(400).json({ message: "Messages are limited to 2,000 characters." });
    const row = { id: crypto.randomUUID(), adviser_user_id: relationship.adviserUserId, student_user_id: relationship.studentUserId, sender_user_id: user.id, message, created_at: new Date().toISOString(), read_at: null };
    await db("adviser_student_messages").insert(row);
    return res.status(201).json({ message: "Message sent.", chat_message: { id: row.id, message: row.message, created_at: row.created_at, mine: true } });
  } catch (error) {
    return res.status(500).json({ message: "Unable to send chat message.", detail: error.message });
  }
});

app.post("/api/chat/messages/:contactUserId/read", requireLogin, async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first();
    if (parseChatHistoryContactId(req.params.contactUserId)) return res.status(403).json({ message: "Chat history is read-only." });
    const relationship = await resolveChatRelationship(user, req.params.contactUserId);
    if (!relationship) return res.status(403).json({ message: "This conversation is not available for your account." });
    const readAt = new Date().toISOString();
    const messageIds = (req.body || {}).messageIds;
    if (messageIds !== undefined && (!Array.isArray(messageIds) || !messageIds.length || messageIds.length > 300 || messageIds.some((id) => typeof id !== "string" || !id.trim()))) {
      return res.status(400).json({ message: "Provide between 1 and 300 message IDs to mark as read." });
    }
    const readQuery = db("adviser_student_messages")
      .where({ adviser_user_id: relationship.adviserUserId, student_user_id: relationship.studentUserId })
      .whereNot({ sender_user_id: user.id })
      .whereNull("read_at");
    if (messageIds) readQuery.whereIn("id", messageIds);
    const updated = await readQuery.update({ read_at: readAt });
    const remaining = await db("adviser_student_messages")
      .where({ adviser_user_id: relationship.adviserUserId, student_user_id: relationship.studentUserId })
      .whereNot({ sender_user_id: user.id }).whereNull("read_at").count({ count: "id" }).first();
    return res.json({ message: updated ? "Messages marked as read." : "No unread messages.", updated: Number(updated || 0), read_at: readAt, unread_count: Number(remaining.count || 0) });
  } catch (error) {
    return res.status(500).json({ message: "Unable to mark messages as read.", detail: error.message });
  }
});

require("./lscp-submissions").registerLscpSubmissions(app, { db, hasActiveAccountSession, loadDistrictSchoolReference, getActiveSchoolYear, multer, PDFDocument, ExcelJS });
require('./user-guides').registerUserGuides(app,{db,hasActiveAccountSession,multer,PDFDocument});

app.use("/api", (req, res, next) => {
  if (String(req.path || "").startsWith("/admin/database/")) return next();
  return res.status(404).json({ message: "API route not found." });
});

app.use((err, req, res, next) => {
  if (!req.path.startsWith("/api/")) {
    return next(err);
  }

  if (err instanceof multer.MulterError) {
    return res.status(400).json({ message: err.message || "File upload failed." });
  }

  if (String((err && err.message) || "").trim()) {
    if (String(err.message).includes("Invalid file type")) {
      return res.status(400).json({ message: err.message });
    }
  }

  if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    return res.status(400).json({ message: "Invalid JSON payload." });
  }

  console.error("API error:", err.message);
  return res.status(500).json({ message: "Internal server error." });
});

const ADMIN_DATABASE_TABLES = [
  "users", "learners", "learning_resources", "online_quizzes", "online_quiz_questions",
  "online_quiz_attempts", "approval_requests", "adm_requests", "student_module_progress",
  "student_attendance", "adviser_student_messages", "lscp_submissions", "user_guides", "user_guide_downloads"
];

app.get("/api/admin/database/status", requireAdmin, async (req, res) => {
  try {
    const tables = [];
    for (const tableName of ADMIN_DATABASE_TABLES) {
      if (!(await db.schema.hasTable(tableName))) continue;
      const result = await db(tableName).count({ count: "*" }).first();
      tables.push({ name: tableName, count: Number(result && result.count) || 0 });
    }
    return res.json({ client: DB_CLIENT, automatic_deletion: false, tables, checked_at: new Date().toISOString() });
  } catch (error) {
    return res.status(500).json({ message: "Failed to read database status.", detail: error.message });
  }
});

app.get("/api/admin/database/backup", requireAdmin, async (req, res) => {
  try {
    const zip = new JSZip();
    const createdAt = new Date().toISOString();
    const manifest = { created_at: createdAt, database_client: DB_CLIENT, automatic_deletion: false, tables: [] };
    for (const tableName of ADMIN_DATABASE_TABLES) {
      if (!(await db.schema.hasTable(tableName))) continue;
      const rows = await db(tableName).select("*");
      const serializedRows = rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [
        key,
        Buffer.isBuffer(value) ? { encoding: "base64", data: value.toString("base64") } : value
      ])));
      zip.file(`${tableName}.json`, JSON.stringify(serializedRows, null, 2));
      manifest.tables.push({ name: tableName, count: rows.length });
    }
    zip.file("manifest.json", JSON.stringify(manifest, null, 2));
    const backup = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
    const stamp = createdAt.replace(/[:.]/g, "-");
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="Project-i-Track-Database-Backup-${stamp}.zip"`);
    res.setHeader("Cache-Control", "private, no-store");
    return res.send(backup);
  } catch (error) {
    return res.status(500).json({ message: "Failed to create database backup.", detail: error.message });
  }
});

app.get("/lscp-submission.html", async (req, res) => {
  try {
    const account = await hasActiveAccountSession(req);
    res.setHeader("Cache-Control", "private, no-store");
    if (!account) return res.redirect("/index.html");
    if (!["principal", "admin", "supervisor"].includes(String(account.role || "").trim().toLowerCase())) {
      return res.status(403).type("text").send("LSCP Submission is available only to school principals, district supervisors and administrators.");
    }
    return res.type("html").send(require("./lscp-submission-page"));
  } catch (error) {
    return res.status(500).type("text").send("Unable to verify LSCP Submission access. Please try again.");
  }
});

app.get('/user-guide.html',async(req,res)=>{
  try{const account=await hasActiveAccountSession(req);res.setHeader('Cache-Control','private, no-store');if(!account)return res.redirect('/index.html');
    if(!['admin','teacher','principal','supervisor','student'].includes(String(account.role || '').trim().toLowerCase()))return res.status(403).type('text').send('This account cannot access user guides.');
    return res.type('html').send(require('./user-guide-page'));
  }catch(_){return res.status(500).type('text').send('Unable to verify user guide access.');}
});

app.use(express.static(__dirname, {
  maxAge: "1h",
  setHeaders(res, filePath) {
    if (/\.(?:html|css|js)$/i.test(filePath)) res.setHeader("Cache-Control", "no-cache, must-revalidate");
  }
}));

async function persistExistingLearningResourceFiles() {
  const rows = await db("learning_resources").select(
    "id", "stored_path", "resource_file_durable", "answer_stored_path", "answer_file_durable"
  );
  const uploadRoot = path.resolve(LEARNING_RESOURCE_UPLOAD_DIR);
  let restoredResources = 0;
  let restoredAnswers = 0;
  for (const row of rows) {
    const update = {};
    const resourcePath = path.resolve(__dirname, String(row.stored_path || ""));
    if (!row.resource_file_durable && row.stored_path && resourcePath.startsWith(uploadRoot + path.sep) && fs.existsSync(resourcePath)) {
      update.resource_file_data = await fs.promises.readFile(resourcePath);
      update.resource_file_durable = true;
      restoredResources += 1;
    }
    const answerPath = path.resolve(__dirname, String(row.answer_stored_path || ""));
    if (!row.answer_file_durable && row.answer_stored_path && answerPath.startsWith(uploadRoot + path.sep) && fs.existsSync(answerPath)) {
      update.answer_file_data = await fs.promises.readFile(answerPath);
      update.answer_file_durable = true;
      restoredAnswers += 1;
    }
    if (Object.keys(update).length) await db("learning_resources").where({ id: row.id }).update(update);
  }
  if (restoredResources || restoredAnswers) {
    console.log(`Persisted ${restoredResources} existing learning resource file(s) and ${restoredAnswers} submitted answer file(s).`);
  }
}

async function persistExistingApprovalDocuments() {
  let restored = 0;
  const admRows = await db("adm_requests").select(
    "id", "psds_endorsement_path", "psds_endorsement_durable", "secondary_document_path", "secondary_document_durable"
  );
  for (const row of admRows) {
    const update = {};
    for (const document of [
      { prefix: "psds_endorsement", storedPath: row.psds_endorsement_path, durable: row.psds_endorsement_durable },
      { prefix: "secondary_document", storedPath: row.secondary_document_path, durable: row.secondary_document_durable }
    ]) {
      const diskPath = resolveApprovalUploadPath(document.storedPath);
      if (!document.durable && diskPath && fs.existsSync(diskPath)) {
        update[`${document.prefix}_data`] = await fs.promises.readFile(diskPath);
        update[`${document.prefix}_original_name`] = path.basename(diskPath);
        update[`${document.prefix}_mime_type`] = path.extname(diskPath).toLowerCase() === ".pdf" ? "application/pdf" : "application/octet-stream";
        update[`${document.prefix}_durable`] = true;
        restored += 1;
      }
    }
    if (Object.keys(update).length) await db("adm_requests").where({ id: row.id }).update(update);
  }

  const learnerRows = await db("approval_requests").select("id", "document_path", "document_durable");
  for (const row of learnerRows) {
    const diskPath = resolveApprovalUploadPath(row.document_path);
    if (!row.document_durable && diskPath && fs.existsSync(diskPath)) {
      await db("approval_requests").where({ id: row.id }).update({
        document_data: await fs.promises.readFile(diskPath),
        document_original_name: path.basename(diskPath),
        document_mime_type: path.extname(diskPath).toLowerCase() === ".pdf" ? "application/pdf" : "application/octet-stream",
        document_durable: true
      });
      restored += 1;
    }
  }
  if (restored) console.log(`Persisted ${restored} existing approval document(s).`);
}

async function startServer() {
  try {
    if (!ADMIN_ACCESS_KEY) {
      throw new Error("ADMIN_ACCESS_KEY is required in environment configuration.");
    }

    await ensureSchema();
    await persistExistingLearningResourceFiles();
    await persistExistingApprovalDocuments();
    await ensureAdminAccount();
    // Submitted records and their documents are retained permanently. Any future
    // deletion must be initiated explicitly by an authenticated administrator.

    const httpServer = app.listen({ port: PORT, host: "0.0.0.0", backlog: 1024 }, () => {
      console.log(`Server running at ${APP_BASE_URL}`);
      console.log(`Database client: ${DB_CLIENT}`);
      console.log("Registration mode: admin approval (email verification disabled).");
    });
    httpServer.keepAliveTimeout = 65000;
    httpServer.headersTimeout = 66000;
    httpServer.requestTimeout = 120000;
  } catch (error) {
    console.error("Failed to initialize server:", error.message);
    process.exit(1);
  }
}

app.get("/api/student/profile", requireLogin, async (req, res) => {
  try {
    const user = await db("users").where({ id: req.session.userId }).first();
    if (!user || String(user.role || "").toLowerCase() !== "student") return res.status(403).json({ message: "Student account access only." });
    const savedModules = await db("student_module_progress").where({ student_user_id: user.id }).orderBy("module_no", "asc");
    const savedByNumber = new Map(savedModules.map((row) => [Number(row.module_no), row]));
    const modules = Array.from({ length: 10 }, (_, index) => {
      const number = index + 1;
      const saved = savedByNumber.get(number);
      return saved || { module_no: number, module_title: `Learning Module ${number}`, status: "not_answered", answered_at: null };
    });
    const attendance = await db("student_attendance").where({ student_user_id: user.id }).orderBy("school_year", "desc");
    return res.json({ user: sanitizeUser(user), modules, attendance });
  } catch (error) {
    return res.status(500).json({ message: "Failed to load student profile.", detail: error.message });
  }
});

app.get("/api/admin/student-attention", requireAdmin, async (req, res) => {
  try {
    const students = await db("users").where({ role: "student" }).andWhere({ approved: true }).select("id", "firstname", "lastname", "lrn", "school");
    const answeredRows = await db("student_module_progress").where({ status: "answered" }).select("student_user_id").count({ answered_count: "id" }).groupBy("student_user_id");
    const answeredMap = new Map(answeredRows.map((row) => [String(row.student_user_id), Number(row.answered_count) || 0]));
    const needsAttention = students.filter((student) => !answeredMap.get(String(student.id))).map((student) => ({ id: student.id, name: `${student.firstname || ""} ${student.lastname || ""}`.trim(), lrn: student.lrn || "", school: student.school || "" }));
    return res.json({ count: needsAttention.length, students: needsAttention });
  } catch (error) {
    return res.status(500).json({ message: "Failed to load student attention alerts.", detail: error.message });
  }
});

startServer();
