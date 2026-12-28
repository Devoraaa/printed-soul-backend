import { Request, Response, NextFunction } from "express"
import path from "path"
import fs from "fs"
import { v4 as uuid } from "uuid"
import { ApiError } from "../api/ApiError"
import { ApiResponse } from "../api/ApiResponse"
import { asyncHandler } from "../api/asyncHandler"
import { getUploadDir } from "../utils/upload"
import { DeviceModel } from "../models/DeviceModel"
import { ProductTemplate } from "../models/ProductTemplate"
import { Category } from "../models/Category"
import { Brand } from "../models/Brand"
import { Image } from "../models/Image"
import { Product } from "../models/Product"
import { Cart } from "../models/Cart"
import { Order } from "../models/Order"
import sharp from "sharp"

export const getTempUploadDir = () => {
  const dir = path.join(getUploadDir(), "temp")
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  return dir
}

export const getCustomOrdersDir = () => {
  const dir = path.join(getUploadDir(), "custom-orders")
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * 1. GET /api/custom/options
 * Returns categories, brands, phone models, and 2D/upload-only product templates
 */
export const getCustomDesignOptions = asyncHandler(async (_req: Request, res: Response) => {
  const [categories, brands, devices, productTemplates] = await Promise.all([
    Category.find({ isActive: true }).sort("sortOrder name").select("name slug image parentCategory"),
    Brand.find({ isActive: true }).sort("name").select("name slug logo"),
    DeviceModel.find({ isActive: true }).populate("brand", "name slug").sort("displayName"),
    ProductTemplate.find({ isActive: true }).populate("category", "name slug image").sort("name"),
  ])

  const [categoriesWithPrice, devicesWithPrice, productTemplatesWithPrice] = await Promise.all([
    Promise.all(
      categories.map(async (c) => ({
        ...c.toObject(),
        basePrice: await getCustomUnitPrice({ type: "upload-only", targetId: c._id.toString() }),
      }))
    ),
    Promise.all(
      devices.map(async (d) => ({
        ...d.toObject(),
        basePrice: await getCustomUnitPrice({
          type: "phone-cover",
          targetId: d._id.toString(),
          prefetched: { device: d },
        }),
      }))
    ),
    Promise.all(
      productTemplates.map(async (t) => ({
        ...t.toObject(),
        basePrice: await getCustomUnitPrice({
          type: "2d-product",
          targetId: t._id.toString(),
          prefetched: { template: t },
        }),
      }))
    ),
  ])



  res.json(
    ApiResponse.success(
      {
        categories: categoriesWithPrice,
        brands,
        devices: devicesWithPrice,
        productTemplates: productTemplatesWithPrice,
      },
      "Custom design options retrieved"
    )
  )
})

/**
 * 2. POST /api/custom/upload
 * Saves the raw uploaded file to uploads/temp/ WITHOUT Sharp compression or resizing.
 * Not stored in MongoDB yet (only persisted after PayU purchase succeeds).
 */
export const uploadTempCustomImage = asyncHandler(async (req: any, res: Response, next: NextFunction) => {
  if (!req.file) return next(new ApiError(400, "Please upload an image file"))

  const meta = await sharp(req.file.path).metadata().catch(() => null)
  if (!meta || !["jpeg", "png", "webp"].includes(meta.format || "")) {
    await fs.promises.unlink(req.file.path).catch(() => {})
    return next(new ApiError(400, "File is not a valid JPEG, PNG or WebP image"))
  }

  res.status(201).json(
    ApiResponse.success(
      {
        tempFilename: req.file.filename,
        tempUrl: `/uploads/temp/${req.file.filename}`,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        size: req.file.size,
      },
      "Original image uploaded for preview (zero quality loss)"
    )
  )
})

/**
 * 3. POST /api/custom/preview
 * Generates mockup preview using existing Phone Cover or 2D Product templates.
 */
export const generateCustomPreview = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const { tempFilename, type, targetId, caseType, templateId } = req.body

  if (!tempFilename || !type || !targetId) {
    return next(new ApiError(400, "tempFilename, type, and targetId are required"))
  }

  const safeFilename = path.basename(tempFilename)
  const tempPath = path.join(getTempUploadDir(), safeFilename)
  if (!fs.existsSync(tempPath)) {
    return next(new ApiError(404, "Uploaded image not found or expired. Please re-upload."))
  }

  let selectedTemplate: any = null

  if (type === "phone-cover") {
    const device = await DeviceModel.findById(targetId)
    if (!device || !device.templates || device.templates.length === 0) {
      return next(new ApiError(404, "Preview template not configured for this phone model"))
    }
    const templates = device.templates
    if (templateId) {
      selectedTemplate = templates.find((t) => t.id === templateId) || templates[0]
    } else if (caseType) {
      const targetKey = caseType === "dual-case" || caseType === "dual-protection" ? "dual" : caseType.split("-")[0]
      selectedTemplate =
        templates.find((t) => t.id?.toLowerCase().includes(targetKey) || t.name?.toLowerCase().includes(targetKey)) ||
        templates[0]
    } else {
      selectedTemplate = templates[0]
    }
  } else if (type === "2d-product") {
    const pTemplate = await ProductTemplate.findById(targetId)
    if (!pTemplate || !pTemplate.templates || pTemplate.templates.length === 0) {
      return next(new ApiError(404, "Preview template not configured for this product"))
    }
    selectedTemplate = templateId
      ? pTemplate.templates.find((t) => t.id === templateId) || pTemplate.templates[0]
      : pTemplate.templates[0]
  } else {
    return next(new ApiError(400, "Invalid preview type"))
  }

  if (!selectedTemplate?.printArea || !selectedTemplate?.templateImageUrl) {
    return next(new ApiError(400, "Print coordinates missing on template"))
  }

  const { generateSingleMockup } = await import("../workers/mockupWorker")
  const designBuffer = await fs.promises.readFile(tempPath)

  const previewBuffer = await generateSingleMockup(
    designBuffer,
    selectedTemplate.templateImageUrl,
    selectedTemplate.printArea,
    selectedTemplate.cameraArea,
    selectedTemplate.blendMode || "multiply",
    selectedTemplate.overlayImageUrl
  )

  const previewFilename = `preview-${uuid()}.webp`
  const previewPath = path.join(getTempUploadDir(), previewFilename)
  await fs.promises.writeFile(previewPath, previewBuffer)

  res.json(
    ApiResponse.success(
      {
        previewFilename,
        previewUrl: `/uploads/temp/${previewFilename}`,
      },
      "Preview generated"
    )
  )
})


/**
 * 4. DELETE /api/custom/temp
 * Deletes temporary uploaded/preview files when customer discards or replaces a design.
 */
/**
 * Safely deletes temporary upload/preview files from uploads/temp/.
 */
export async function cleanupTempCustomFiles(tempFilename?: string, previewFilename?: string): Promise<void> {
  const tempDir = getTempUploadDir()
  for (const name of [tempFilename, previewFilename]) {
    if (!name) continue
    const safeName = path.basename(name)
    const filePath = path.join(tempDir, safeName)
    if (fs.existsSync(filePath) && !(await isDesignFileInUse(safeName))) {
      await fs.promises.unlink(filePath).catch(() => {})
    }
  }
}

/** A temp file is still needed while a cart, or an order not yet promoted, points at it. */
async function isDesignFileInUse(name: string): Promise<boolean> {
  const match = [{ "customDesign.tempFilename": name }, { "customDesign.previewFilename": name }]
  const [inCart, inOrder] = await Promise.all([
    Cart.exists({ items: { $elemMatch: { $or: match } } }),
    Order.exists({
      items: { $elemMatch: { $or: match, "customDesign.imageId": { $exists: false } } },
    }),
  ])
  return Boolean(inCart || inOrder)
}

/** Removes abandoned uploads so anonymous visitors cannot fill the disk over time. */
async function sweepTempUploads(): Promise<void> {
  const maxAgeMs = 7 * 24 * 60 * 60 * 1000
  const tempDir = getTempUploadDir()
  for (const name of await fs.promises.readdir(tempDir)) {
    const stats = await fs.promises.stat(path.join(tempDir, name)).catch(() => null)
    if (stats?.isFile() && Date.now() - stats.mtimeMs > maxAgeMs) {
      await cleanupTempCustomFiles(name)
    }
  }
}

setInterval(() => {
  sweepTempUploads().catch((err) => console.error("Temp upload sweep failed:", err.message))
}, 6 * 60 * 60 * 1000).unref()

/**
 * Keeps only the fields a client is allowed to set and confirms the artwork exists,
 * so an order can never be placed without a print file.
 */
export function sanitizeCustomDesign(input: any) {
  const tempFilename = path.basename(String(input?.tempFilename || ""))
  if (!tempFilename || !fs.existsSync(path.join(getTempUploadDir(), tempFilename))) {
    throw new ApiError(400, "Your uploaded design has expired. Please upload it again.")
  }
  const preview = input.previewFilename ? path.basename(String(input.previewFilename)) : undefined
  const hasPreview = Boolean(preview && fs.existsSync(path.join(getTempUploadDir(), preview)))
  return {
    tempFilename,
    previewFilename: hasPreview ? preview : undefined,
    previewUrl: hasPreview ? `/uploads/temp/${preview}` : undefined,
    originalName: input.originalName,
    mimeType: input.mimeType,
    size: input.size,
    productType: input.productType,
    categoryName: input.categoryName,
    targetId: input.targetId,
    targetName: input.targetName,
    caseType: input.caseType,
  }
}

export const discardTempCustomFiles = asyncHandler(async (req: Request, res: Response) => {
  const { tempFilename, previewFilename } = req.body || {}
  await cleanupTempCustomFiles(tempFilename, previewFilename)
  res.json(ApiResponse.success({}, "Temporary custom design files discarded"))
})

export async function promoteCustomImagesForOrder(order: any): Promise<void> {
  const tempDir = getTempUploadDir()
  const permDir = getCustomOrdersDir()
  let modified = false

  for (const item of order.items || []) {
    if (!item.isCustom || !item.customDesign?.tempFilename) continue
    if (item.customDesign.imageId) continue // already promoted

    const safeTempName = path.basename(item.customDesign.tempFilename)
    const srcPath = path.join(tempDir, safeTempName)
    if (!fs.existsSync(srcPath)) continue

    const permFilename = `${order.orderNumber}-${safeTempName}`
    const destPath = path.join(permDir, permFilename)
    await fs.promises.copyFile(srcPath, destPath)

    const stats = await fs.promises.stat(destPath)
    const imgDoc = await Image.create({
      filename: item.customDesign.originalName || permFilename,
      contentType: item.customDesign.mimeType || "application/octet-stream",
      url: `/uploads/custom-orders/${permFilename}`,
      size: stats.size,
      uploadedBy: order.user?._id || order.user || undefined,
    })

    item.customDesign.imageId = imgDoc._id
    item.customDesign.imageUrl = `/api/images/${imgDoc._id}`

    // Also move preview image to permanent folder if it exists
    if (item.customDesign.previewFilename) {
      const safePreview = path.basename(item.customDesign.previewFilename)
      const prevSrc = path.join(tempDir, safePreview)
      if (fs.existsSync(prevSrc)) {
        const prevPermName = `${order.orderNumber}-${safePreview}`
        const prevDest = path.join(permDir, prevPermName)
        await fs.promises.copyFile(prevSrc, prevDest)
        item.customDesign.previewUrl = `/uploads/custom-orders/${prevPermName}`
        item.image = item.customDesign.previewUrl
      }
    } else {
      item.image = item.customDesign.imageUrl
    }

    modified = true
  }

  if (modified) {
    order.markModified("items")
  }
}


/**
 * Shared helper for getOptions, Cart & Order: resolves authoritative unit price
 * from DeviceModel, ProductTemplate, or Category (e.g. Mugs/Tumblers).
 */
export async function getCustomUnitPrice({
  type,
  targetId,
  prefetched,
}: {
  type: "phone-cover" | "2d-product" | "upload-only" | string
  targetId: string
  prefetched?: { device?: { basePrice?: number }; template?: { basePrice?: number } }
}): Promise<number> {
  if (type === "phone-cover") {
    const device = prefetched?.device ?? (await DeviceModel.findById(targetId).select("basePrice"))
    if (!device) throw new ApiError(404, "Phone model not found")
    return device.basePrice || 499
  }

  const template = prefetched?.template ?? (await ProductTemplate.findById(targetId).select("basePrice"))
  if (template) {
    return template.basePrice || 499
  }

  const category = await Category.findById(targetId).select("_id")
  if (category) {
    const sampleProduct = await Product.findOne({ category: category._id, isActive: true }).select("price")
    return sampleProduct?.price || 499
  }

  throw new ApiError(404, "Selected custom product not found")
}

/**
 * Shared helper for Cart & Order: resolves authoritative price & item name
 * from DeviceModel, ProductTemplate, or Category (e.g. Mugs/Tumblers).
 */
export async function resolveCustomDesignTarget(customDesign: any): Promise<{ price: number; name: string }> {
  const price = await getCustomUnitPrice({
    type: customDesign.productType,
    targetId: customDesign.targetId,
  })

  if (customDesign.productType === "phone-cover") {
    const device = await DeviceModel.findById(customDesign.targetId).select("displayName")
    if (!device) throw new ApiError(404, "Phone model not found")
    const caseLabel = customDesign.caseType ? ` (${customDesign.caseType})` : ""
    return {
      price,
      name: `Custom Phone Cover - ${device.displayName}${caseLabel}`,
    }
  }

  const template = await ProductTemplate.findById(customDesign.targetId)
    .select("name displayName category")
    .populate("category", "name")
  if (template) {
    const catName = (template.category as any)?.name || customDesign.categoryName || "Custom"
    return {
      price,
      name: `Custom ${catName} - ${template.displayName || template.name}`,
    }
  }

  const category = await Category.findById(customDesign.targetId).select("name")
  if (category) {
    return {
      price,
      name: `Custom ${category.name}`,
    }
  }

  throw new ApiError(404, "Selected custom product not found")
}
