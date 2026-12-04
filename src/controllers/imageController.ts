import { Request, Response, NextFunction } from "express"
import { Image } from "../models/Image"
import { ApiError } from "../api/ApiError"
import { ApiResponse } from "../api/ApiResponse"
import { asyncHandler } from "../api/asyncHandler"
import { imageService } from "../services/imageService"

// Upload single image
export const uploadImage = asyncHandler(async (req: any, res: Response, next: NextFunction) => {
  if (!req.file) return next(new ApiError(400, "No image file provided"))
  const imageId = await imageService.saveImage(req.file.filename, req.file.originalname, req.file.mimetype, req.file.size, req.user?.id)
  res.status(201).json(ApiResponse.success({ imageId, url: `/api/images/${imageId}` }, "Image uploaded"))
})

// Upload multiple images
export const uploadImages = asyncHandler(async (req: any, res: Response, next: NextFunction) => {
  if (!req.files || !Array.isArray(req.files) || req.files.length === 0) {
    return next(new ApiError(400, "No image files provided"))
  }
  const imageIds = await imageService.saveImages(req.files, req.user?.id)
  const urls = imageIds.map((id) => ({ imageId: id, url: `/api/images/${id}` }))
  res.status(201).json(ApiResponse.success(urls, "Images uploaded"))
})

import path from "path"
import fs from "fs"
import { getUploadDir } from "../utils/upload"

// Serve image by ID (public)
export const serveImage = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const image = await Image.findById(req.params.id)
  if (!image) return next(new ApiError(404, "Image not found"))

  if (image.url && image.url.startsWith("/uploads")) {
    const uploadDir = getUploadDir()
    const filepath = path.join(uploadDir, image.url.replace(/^\/uploads\/?/, ""))
    
    // Check if file exists to prevent 500 ENOENT error stack traces
    if (!fs.existsSync(filepath)) {
      // In local dev, images uploaded to VPS won't exist locally. Return 404 cleanly.
      return res.status(404).json({ success: false, message: "Image not found on local filesystem" });
    }

    res.set("Cache-Control", "public, max-age=31536000, immutable")
    return res.sendFile(filepath)
  }

  res.set("Content-Type", image.contentType)
  res.set("Cache-Control", "public, max-age=31536000, immutable") // 1 year cache
  res.send(image.data)
})

// Delete image (admin)
export const deleteImage = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const image = await Image.findById(req.params.id)
  if (!image) return next(new ApiError(404, "Image not found"))
  await image.deleteOne()
  res.json(ApiResponse.success({}, "Image deleted"))
})

// Download original full-quality image (admin)
export const downloadImage = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const image = await Image.findById(req.params.id)
  if (!image) return next(new ApiError(404, "Image not found"))

  if (image.url && image.url.startsWith("/uploads")) {
    const uploadDir = getUploadDir()
    const filepath = path.join(uploadDir, image.url.replace(/^\/uploads\/?/, ""))
    if (!fs.existsSync(filepath)) {
      return next(new ApiError(404, "Image file not found on disk"))
    }
    return res.download(filepath, image.filename)
  }

  if (image.data) {
    res.set("Content-Type", image.contentType)
    res.set("Content-Disposition", `attachment; filename="${encodeURIComponent(image.filename)}"`)
    return res.send(image.data)
  }

  return next(new ApiError(404, "Image data missing"))
})