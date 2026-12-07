import { Router } from "express"
import multer from "multer"
import path from "path"
import { ApiError } from "../api/ApiError"
import { optionalAuth } from "../middlewares/authMiddleware"
import {
  getCustomDesignOptions,
  uploadTempCustomImage,
  generateCustomPreview,
  discardTempCustomFiles,
  getTempUploadDir,
} from "../controllers/customDesignController"

const tempStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, getTempUploadDir())
  },
  filename: (_req, file, cb) => {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9)
    cb(null, `orig-${uniqueSuffix}${path.extname(file.originalname)}`)
  },
})

const tempUpload = multer({
  storage: tempStorage,
  limits: { fileSize: 30 * 1024 * 1024 }, // 30MB max
  fileFilter: (_req, file, cb) => {
    const allowed = ["image/jpeg", "image/jpg", "image/png", "image/webp", "image/heic", "image/heif"]
    if (allowed.includes(file.mimetype)) cb(null, true)
    else cb(new ApiError(400, "Only JPEG, PNG, HEIC and WebP images are allowed"))
  },
})

const router = Router()

router.get("/options", getCustomDesignOptions)
router.post("/upload", optionalAuth, tempUpload.single("image"), uploadTempCustomImage)
router.post("/preview", optionalAuth, generateCustomPreview)
router.delete("/temp", optionalAuth, discardTempCustomFiles)

export default router