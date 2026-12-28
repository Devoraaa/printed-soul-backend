import { Router } from "express"
import multer from "multer"
import rateLimit from "express-rate-limit"
import { ApiError } from "../api/ApiError"
import { optionalAuth } from "../middlewares/authMiddleware"
import {
  getCustomDesignOptions,
  uploadTempCustomImage,
  generateCustomPreview,
  discardTempCustomFiles,
  getTempUploadDir,
} from "../controllers/customDesignController"

// Extension comes from the checked mimetype, never from the client's filename
const EXTENSIONS: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
}

const heavyLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, message: "Too many uploads, please try later" })

const tempStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, getTempUploadDir())
  },
  filename: (_req, file, cb) => {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9)
    cb(null, `orig-${uniqueSuffix}${EXTENSIONS[file.mimetype]}`)
  },
})

const tempUpload = multer({
  storage: tempStorage,
  limits: { fileSize: 30 * 1024 * 1024 }, // 30MB max
  fileFilter: (_req, file, cb) => {
    if (EXTENSIONS[file.mimetype]) cb(null, true)
    else cb(new ApiError(400, "Only JPEG, PNG and WebP images are allowed"))
  },
})

const router = Router()

router.get("/options", getCustomDesignOptions)
router.post("/upload", heavyLimiter, optionalAuth, tempUpload.single("image"), uploadTempCustomImage)
router.post("/preview", heavyLimiter, optionalAuth, generateCustomPreview)
router.delete("/temp", optionalAuth, discardTempCustomFiles)

export default router