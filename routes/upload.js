/**
 * READORA - Image Upload Engine
 * Supports:
 * 1. Cloudinary Permanent Cloud Storage (Render / Cloud Production)
 * 2. Secure buffer processing via Multer memory storage (never writes to ephemeral disk)
 * 3. Strict MIME type & size verification (max 5MB)
 * 4. Development fallback to base64 data URI when Cloudinary credentials are not yet configured
 */

const express = require('express');
const router = express.Router();
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const cloudinary = require('cloudinary').v2;
const { authMiddleware, requirePostingAllowed } = require('../middleware/authMiddleware');
const { moderateImage, enforceModerationOutcome } = require('../utils/moderation');

const uploadRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 25,
  skip: () => process.env.NODE_ENV === 'test',
  keyGenerator: (req) => String((req.user && req.user.id) || 'anon'),
  message: { success: false, message: 'Upload limit exceeded. Please wait before uploading more images.' },
  standardHeaders: true,
  legacyHeaders: false
});

// Configure Cloudinary from environment variables
if (process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME.trim(),
    api_key: process.env.CLOUDINARY_API_KEY.trim(),
    api_secret: process.env.CLOUDINARY_API_SECRET.trim(),
    secure: true
  });
}

// Memory storage keeps file buffers in RAM, avoiding Render's ephemeral filesystem
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024 // 5 MB maximum
  },
  fileFilter: (req, file, cb) => {
    const allowedMime = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (allowedMime.includes(file.mimetype.toLowerCase())) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only JPEG, PNG, WEBP, and GIF images are permitted.'));
    }
  }
});

// POST /api/upload/image - Upload single image (validated & AI-moderated before public storage)
router.post('/image', authMiddleware, requirePostingAllowed, uploadRateLimiter, (req, res) => {
  upload.single('image')(req, res, async (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ success: false, message: 'Image exceeds maximum size limit of 5MB.' });
      }
      return res.status(400).json({ success: false, message: err.message || 'Error processing image.' });
    }

    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ success: false, message: 'No image file was provided.' });
    }

    const modResult = await moderateImage({
      buffer: req.file.buffer,
      mimeType: req.file.mimetype,
      filename: req.file.originalname,
      contentType: 'upload_image',
      userId: req.user.id
    });

    if (modResult.invalidFormat) {
      return res.status(400).json({
        success: false,
        message: modResult.reason || 'Invalid or corrupted image file.'
      });
    }

    if (modResult.unavailable) {
      return res.status(503).json({
        success: false,
        message: modResult.reason || 'Image safety moderation is temporarily unavailable. Please try again later.'
      });
    }

    if (!modResult.allowed) {
      const outcome = await enforceModerationOutcome({
        userId: req.user.id,
        contentType: 'upload_image',
        contentId: req.file.originalname || 'upload',
        rawExcerpt: req.file.originalname || 'Uploaded image',
        verdict: modResult,
        buffer: req.file.buffer,
        mimeType: modResult.sanitizedMime || req.file.mimetype
      });
      return res.status(outcome.httpStatus).json({
        success: false,
        message: modResult.reason || 'Uploaded image violates READORA content safety rules.',
        moderation: outcome
      });
    }

    const cleanBuffer = modResult.sanitizedBuffer || req.file.buffer;
    const cleanMime = modResult.sanitizedMime || req.file.mimetype;

    const hasCloudinary = !!(
      process.env.CLOUDINARY_CLOUD_NAME &&
      process.env.CLOUDINARY_API_KEY &&
      process.env.CLOUDINARY_API_SECRET
    );

    if (hasCloudinary) {
      try {
        const uploadStream = cloudinary.uploader.upload_stream(
          {
            folder: 'readora_uploads',
            resource_type: 'image'
          },
          (cloudErr, result) => {
            if (cloudErr || !result) {
              console.error('Cloudinary upload error:', cloudErr);
              return res.status(500).json({ success: false, message: 'Failed to upload image to permanent cloud storage.' });
            }

            return res.json({
              success: true,
              message: 'Image uploaded successfully to Cloudinary.',
              url: result.secure_url,
              publicId: result.public_id,
              provider: 'cloudinary'
            });
          }
        );

        uploadStream.end(cleanBuffer);
      } catch (streamErr) {
        console.error('Cloudinary stream error:', streamErr);
        return res.status(500).json({ success: false, message: 'Upload stream failed.' });
      }
    } else {
      // Local development fallback: encode sanitized buffer to base64 Data URI
      const base64 = cleanBuffer.toString('base64');
      const dataUri = `data:${cleanMime};base64,${base64}`;

      return res.json({
        success: true,
        message: 'Image processed successfully (Local Dev Mode). Configure Cloudinary for cloud production.',
        url: dataUri,
        provider: 'local_dev'
      });
    }
  });
});

module.exports = router;

