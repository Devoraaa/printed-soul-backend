import { Request, Response, NextFunction } from "express"
import { Product } from "../models/Product"
import { ApiError } from "../api/ApiError"
import { ApiResponse } from "../api/ApiResponse"
import { asyncHandler } from "../api/asyncHandler"
import { QueryFeatures } from "../api/QueryFeatures"
import { imageService } from "../services/imageService"
import { parseProductName } from "../utils/productNameParser"

import mongoose from "mongoose"
import { v4 as uuid } from "uuid"

// Helper: generate slug
const slugify = (text: string) =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "")

export const getProducts = asyncHandler(async (req: Request, res: Response) => {
  const page = parseInt(req.query.page as string) || 1
  const limit = parseInt(req.query.limit as string) || 20
  const skip = (page - 1) * limit
  const groupByDesign = req.query.groupByDesign === "true"
  const hasDeviceModelFilter = !!req.query.deviceModel

  // Build base match filter
  const matchStage: any = {
    isActive: true,
    $or: [{ status: "active" }, { status: { $exists: false } }, { status: null }]
  }

  // Search filter
  if (req.query.search) {
    const searchString = req.query.search as string
    const words = searchString.split(" ").filter(w => w.length > 2)
    const searchRegexes = words.length > 0 ? words.map(w => new RegExp(w, "i")) : [new RegExp(searchString, "i")]
    const [devices, brands] = await Promise.all([
      mongoose.model("DeviceModel").find({ $or: searchRegexes.flatMap(r => [{ name: r }, { displayName: r }]) }).select("_id"),
      mongoose.model("Brand").find({ name: { $in: searchRegexes } }).select("_id")
    ])
    const fullRegex = new RegExp(searchString, "i")
    const orConditions: any[] = [{ name: fullRegex }, { description: fullRegex }, { tags: fullRegex }]
    if (devices.length > 0) orConditions.push({ deviceModels: { $in: devices.map((d: any) => d._id) } })
    if (brands.length > 0) orConditions.push({ brand: { $in: brands.map((b: any) => b._id) } })
    matchStage.$and = [{ $or: orConditions }]
  }

  // Category filter (parent -> includes children)
  if (req.query.category) {
    const { Category } = await import("../models/Category")
    const catId = req.query.category as string
    const parentCat = await Category.findOne({ $or: [{ _id: mongoose.isValidObjectId(catId) ? catId : null }, { slug: catId }], isActive: true })
    if (parentCat) {
      const children = await Category.find({ parentCategory: parentCat._id, isActive: true }).select("_id")
      matchStage.category = { $in: [parentCat._id, ...children.map((c: any) => c._id)] }
    } else if (mongoose.isValidObjectId(catId)) {
      matchStage.category = new mongoose.Types.ObjectId(catId)
    }
  }

  // Brand filter
  if (req.query.brand) {
    const brandIdOrSlug = req.query.brand as string
    const brandDoc = await mongoose.model("Brand").findOne({ $or: [{ _id: mongoose.isValidObjectId(brandIdOrSlug) ? brandIdOrSlug : null }, { slug: brandIdOrSlug }] })
    if (brandDoc) matchStage.brand = brandDoc._id
    else if (mongoose.isValidObjectId(brandIdOrSlug)) matchStage.brand = new mongoose.Types.ObjectId(brandIdOrSlug)
  }

  // Device Model filter
  if (req.query.deviceModel) {
    const dmIdOrSlug = req.query.deviceModel as string
    const dmDoc = await mongoose.model("DeviceModel").findOne({ $or: [{ _id: mongoose.isValidObjectId(dmIdOrSlug) ? dmIdOrSlug : null }, { slug: dmIdOrSlug }] })
    if (dmDoc) matchStage.deviceModels = { $in: [dmDoc._id] }
    else if (mongoose.isValidObjectId(dmIdOrSlug)) matchStage.deviceModels = { $in: [new mongoose.Types.ObjectId(dmIdOrSlug)] }
  }

  // Price Range filter
  if (req.query.minPrice || req.query.maxPrice) {
    matchStage.price = {}
    if (req.query.minPrice) matchStage.price.$gte = Number(req.query.minPrice)
    if (req.query.maxPrice) matchStage.price.$lte = Number(req.query.maxPrice)
  }

  // groupByDesign=true + no deviceModel -> 1 card per designSlug
  if (groupByDesign && !hasDeviceModelFilter) {
    const pipeline: any[] = [
      { $match: matchStage },
      { $sort: { createdAt: -1 } },
      { $group: { _id: { $ifNull: ["$designSlug", { $toString: "$_id" }] }, doc: { $first: "$$ROOT" } } },
      { $replaceRoot: { newRoot: "$doc" } },
      { $sort: { createdAt: -1 } },
    ]
    const countResult = await Product.aggregate([...pipeline, { $count: "total" }])
    const total = countResult[0]?.total || 0
    pipeline.push({ $skip: skip }, { $limit: limit })
    const rawProducts = await Product.aggregate(pipeline)
    const products = await Product.populate(rawProducts, [
      { path: "category", select: "name slug parentCategory" },
      { path: "brand", select: "name slug" },
      { path: "deviceModels", select: "name slug displayName" },
      { path: "images", select: "url" },
    ])
    return res.json(ApiResponse.success(products, "Products retrieved", { total, page, limit }))
  }

  // Normal (non-grouped) query
  const total = await Product.countDocuments(matchStage)
  const products = await Product.find(matchStage)
    .populate("category", "name slug parentCategory")
    .populate("brand", "name slug")
    .populate("deviceModels", "name slug displayName")
    .populate("images", "url")
    .sort("-createdAt")
    .skip(skip)
    .limit(limit)

  res.json(ApiResponse.success(products, "Products retrieved", { total, page, limit }))
})

export const getProductBySlug = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const product = await Product.findOne({
    slug: req.params.slug,
    isActive: true,
    $or: [{ status: "active" }, { status: { $exists: false } }, { status: null }],
  })
    .populate("category", "name slug")
    .populate("brand", "name slug")
    .populate("deviceModels", "name slug displayName brand")
    .populate("images", "url")

  if (!product) return next(new ApiError(404, "Product not found"))

  // If this product belongs to a design (designSlug), find all companion phone models
  let siblingModels: any[] = []
  if (product.designSlug) {
    const cleanBase = product.designSlug
      .toLowerCase()
      .replace(/-(dual|metal|glass|hard|soft|wallet)-case.*$/i, "")
      .replace(/-(iphone|samsung|galaxy|vivo|oppo|xiaomi)[\w-]*$/i, "")
      .replace(/-+$/, "")
      .trim()

    const siblings = await Product.find({
      $and: [
        {
          $or: [
            { designSlug: product.designSlug },
            { designSlug: cleanBase },
            { designSlug: new RegExp(`^${cleanBase}(-|$)`, "i") },
          ],
        },
        {
          $or: [{ status: "active" }, { status: { $exists: false } }, { status: null }],
        },
      ],
      ...(product.caseType ? { caseType: product.caseType } : {}),
      isActive: true,
    })
      .populate("deviceModels", "name slug displayName brand")
      .select("name slug deviceModels price comparePrice caseType")
      .lean()

    const modelToProductMap = new Map<string, any>()

    for (const s of siblings as any[]) {
      if (s.deviceModels && Array.isArray(s.deviceModels)) {
        for (const m of s.deviceModels as any[]) {
          if (m && m._id) {
            const mId = m._id.toString()
            const existing = modelToProductMap.get(mId)
            const isDedicated =
              s.deviceModels.length === 1 ||
              (m.name && s.slug?.toLowerCase().includes(String(m.name).toLowerCase())) ||
              (m.slug && s.slug?.toLowerCase().includes(String(m.slug).toLowerCase()))

            if (!existing || isDedicated) {
              modelToProductMap.set(mId, {
                _id: m._id,
                name: m.name,
                displayName: m.displayName || m.name,
                brand: m.brand,
                productSlug: s.slug,
                productName: s.name,
                price: s.price,
              })
            }
          }
        }
      }
    }

    siblingModels = Array.from(modelToProductMap.values())
  }

  // Also include product's own deviceModels if not already present
  if (product.deviceModels && Array.isArray(product.deviceModels)) {
    product.deviceModels.forEach((m: any) => {
      if (m && m._id) {
        const mId = m._id.toString()
        if (!siblingModels.some((sm) => sm._id.toString() === mId)) {
          siblingModels.push({
            _id: m._id,
            name: m.name,
            displayName: m.displayName || m.name,
            brand: m.brand,
            productSlug: product.slug,
            productName: product.name,
            price: product.price,
          })
        }
      }
    })
  }

  // Sort by displayName alphabetically
  siblingModels.sort((a, b) => (a.displayName || "").localeCompare(b.displayName || ""))

  const productObj: any = product.toObject()
  productObj.relatedModels = siblingModels

  res.json(ApiResponse.success(productObj, "Product retrieved"))
})

export const getFeaturedProducts = asyncHandler(async (req: Request, res: Response) => {
  const products = await Product.find({ isFeatured: true, isActive: true, $or: [{ status: "active" }, { status: { $exists: false } }, { status: null }] })
    .limit(8)
    .populate("category", "name slug")
    .populate("brand", "name slug")
    .populate("images", "url")
    .sort("-createdAt")
  res.json(ApiResponse.success(products, "Featured products retrieved"))
})

export const getProductsByDevice = asyncHandler(async (req: Request, res: Response) => {
  const { deviceSlug } = req.params
  const { DeviceModel } = await import("../models/DeviceModel")
  const device = await DeviceModel.findOne({ slug: deviceSlug })
  if (!device) return res.json(ApiResponse.success([], "No products for this device"))

  const products = await Product.find({ deviceModels: device._id, isActive: true, $or: [{ status: "active" }, { status: { $exists: false } }, { status: null }] })
    .populate("category", "name slug")
    .populate("brand", "name slug")

  res.json(ApiResponse.success(products, `Products for ${device.displayName}`))
})

export const createProduct = asyncHandler(async (req: any, res: Response, next: NextFunction) => {
  const { name, description, shortDescription, price, comparePrice, category, brand, deviceModels, stock, tags, sku, isFeatured, lowStockThreshold, weight, priority, caseType, designSlug } = req.body

  const slug = slugify(name)
  const exists = await Product.findOne({ slug })
  if (exists) return next(new ApiError(400, "Product with this name already exists"))

  // Auto-parse the product name to extract designSlug + caseType
  const parsed = parseProductName(name)
  const finalDesignSlug = designSlug || parsed.designSlug
  const finalCaseType   = caseType   || parsed.caseType

  let imageIds: string[] = []
  if (req.files && Array.isArray(req.files)) {
    imageIds = await imageService.saveImages(req.files, req.user?.id)
  }

  const product = await Product.create({
    name, slug, description, shortDescription, price, comparePrice, category, brand,
    deviceModels: deviceModels ? (Array.isArray(deviceModels) ? deviceModels : [deviceModels]) : [],
    images: imageIds,
    stock: parseInt(stock) || 0,
    tags: tags ? (Array.isArray(tags) ? tags : tags.split(",").map((t: string) => t.trim())) : [],
    sku: sku || `PSS-${Date.now()}`,
    isFeatured: isFeatured === "true" || isFeatured === true,
    lowStockThreshold: parseInt(lowStockThreshold) || 5,
    weight,
    priority: parseInt(priority) || 0,
    designSlug: finalDesignSlug,
    caseType: finalCaseType,
  })

  res.status(201).json(ApiResponse.success(product, "Product created"))
})


export const updateProduct = asyncHandler(async (req: any, res: Response, next: NextFunction) => {
  const product = await Product.findById(req.params.id)
  if (!product) return next(new ApiError(404, "Product not found"))

  const updatable = ["name", "description", "shortDescription", "price", "comparePrice", "category", "brand", "deviceModels", "stock", "tags", "isFeatured", "isActive", "status", "lowStockThreshold", "weight", "sku", "priority", "caseType", "designSlug"]
  updatable.forEach((field) => { if (req.body[field] !== undefined) (product as any)[field] = req.body[field] })

  // Auto-activate when status is set to active
  if (req.body.status === "active") {
    product.isActive = true
  }
  // Auto-deactivate when status is draft/archived
  if (req.body.status === "draft" || req.body.status === "archived") {
    product.isActive = false
  }

  // If name changed: re-slug + re-parse (unless admin explicitly sent caseType/designSlug)
  if (req.body.name && req.body.name !== product.name) {
    product.name = req.body.name
    product.slug = slugify(req.body.name)
    const parsed = parseProductName(req.body.name)
    if (!req.body.designSlug) (product as any).designSlug = parsed.designSlug
    if (!req.body.caseType)   (product as any).caseType   = parsed.caseType
  } else if (req.body.name) {
    product.name = req.body.name
  }

  // Handle new image uploads
  let finalImageIds = [...product.images]
  
  if (req.body.existingImageOrder) {
    try {
      const order = JSON.parse(req.body.existingImageOrder)
      // re-order the existing images according to order
      finalImageIds = order.map((id: string) => new mongoose.Types.ObjectId(id))
    } catch (e) {
      console.error("Invalid existingImageOrder", e)
    }
  }

  if (req.files && Array.isArray(req.files) && req.files.length > 0) {
    const newImageIds = await imageService.saveImages(req.files, req.user?.id)
    finalImageIds = [...finalImageIds, ...newImageIds.map((id) => id as any)]
  }

  product.images = finalImageIds as any


  await product.save()
  res.json(ApiResponse.success(product, "Product updated"))
})

export const deleteProduct = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const product = await Product.findById(req.params.id)
  if (!product) return next(new ApiError(404, "Product not found"))
  await (product as any).softDelete()
  res.json(ApiResponse.success({}, "Product deleted"))
})

export const removeProductImage = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const { id, imageId } = req.params
  const product = await Product.findById(id)
  if (!product) return next(new ApiError(404, "Product not found"))

  await imageService.deleteImage(imageId)
  product.images = product.images.filter((img) => img.toString() !== imageId)
  await product.save()
  res.json(ApiResponse.success({}, "Image removed"))
})

// Admin: get all products (including inactive), with optional status filter
export const adminGetProducts = asyncHandler(async (req: Request, res: Response) => {
  // Build base filter — allow filtering by status if passed as query param
  const baseFilter: any = {}
  if (req.query.status) {
    baseFilter.status = req.query.status
  }
  if (req.query.sku) {
    baseFilter.sku = { $regex: req.query.sku, $options: 'i' }
  }
  // Allow fetching a specific product by _id
  if (req.query._id) {
    baseFilter._id = req.query._id
  }

  const queryObj = { ...req.query }
  delete queryObj.status
  delete queryObj.sku
  delete queryObj._id

  const features = new QueryFeatures(
    Product.find(baseFilter)
      .populate("category", "name")
      .populate("brand", "name")
      .populate("images", "url") as any,
    queryObj
  )
  features.search(["name", "sku"]).sort().limitFields().paginate()

  const [products, total] = await Promise.all([features.query, Product.countDocuments(baseFilter)])
  res.json(ApiResponse.success(products, "All products", { total }))
})

export const generateManualMockup = asyncHandler(async (req: any, res: Response, next: NextFunction) => {
  const { id } = req.params
  const product = await Product.findById(id).populate("deviceModels")
  if (!product) return next(new ApiError(404, "Product not found"))
  
  if (!req.file) return next(new ApiError(400, "Please upload a design image"))

  const deviceModel = product.deviceModels?.[0] as any
  if (!deviceModel) return next(new ApiError(400, "Product has no device model associated"))

  const { generateSingleMockup } = await import("../workers/mockupWorker")
  const { uploadBuffer } = await import("../utils/upload")
  const { Image } = await import("../models/Image")

  if (!deviceModel.templates || deviceModel.templates.length === 0) {
    return next(new ApiError(400, `Device ${deviceModel.name} is missing templates or coordinates.`))
  }

  const designBuffer = req.file.buffer
  const generatedImageIds = []

  for (const template of deviceModel.templates) {
    if (!template.printArea) continue;
    await new Promise((resolve) => setImmediate(resolve))
    
    const buffer = await generateSingleMockup(
      designBuffer, 
      template.templateImageUrl, 
      template.printArea, 
      template.cameraArea, 
      template.blendMode || 'multiply', 
      template.overlayImageUrl
    )
    const filename = `mockups/manual/${product._id}-${template.id}-${uuid()}.webp`
    const url = await uploadBuffer(filename, buffer, "image/webp")
    const imgDoc = await Image.create({
      filename: filename.split('/').pop(),
      contentType: "image/webp",
      size: buffer.length,
      url: url,
    })
    generatedImageIds.push(imgDoc._id)
  }

  product.images = [...product.images, ...generatedImageIds]
  await product.save()

  // Return updated product
  const updatedProduct = await Product.findById(product._id).populate("images")
  res.json(ApiResponse.success(updatedProduct, "Mockup generated manually"))
})

/**
 * GET /api/products/design/:designSlug?deviceModel=<id>
 *
 * Returns ALL case-type variants for a given design. Only relevant for mobile
 * cover products (dual-case, metal-case, glass-case etc.).
 *
 * Response includes:
 *   showSwitcher  — false for mugs/frames/tumblers etc. Frontend must NOT render buttons if false.
 *   variants      — list of products sharing this designSlug (only if showSwitcher=true)
 *   available     — whether the variant supports the requested deviceModel
 */
const MOBILE_CASE_TYPES = new Set(["dual-case", "metal-case", "glass-case", "hard-case", "soft-case", "wallet-case"])

export const getDesignVariants = asyncHandler(async (req: Request, res: Response) => {
  const { designSlug } = req.params
  const { deviceModel } = req.query  // optional ObjectId

  // Compute clean base design slug: e.g. "bori-dual-case" -> "bori"
  const cleanBase = designSlug
    .toLowerCase()
    .replace(/-(dual|metal|glass|hard|soft|wallet)-case.*$/i, "")
    .replace(/-(iphone|samsung|galaxy|vivo|oppo|xiaomi)[\w-]*$/i, "")
    .replace(/-+$/, "")
    .trim()

  // Find all products matching this design or clean base
  const variants = await Product.find({
    $or: [
      { designSlug: designSlug },
      { designSlug: cleanBase },
      { designSlug: new RegExp(`^${cleanBase}(-|$)`, "i") },
      { name: new RegExp(`^${cleanBase}\\b`, "i"), caseType: { $in: Array.from(MOBILE_CASE_TYPES) } },
    ],
    isActive: true,
  })
    .populate("images", "url")
    .select("name slug caseType price comparePrice images stock deviceModels designSlug")
    .lean()

  // Only mobile case types get the switcher — mugs, frames, tumblers etc. get nothing
  const isMobileDesign = variants.some((v: any) => MOBILE_CASE_TYPES.has(v.caseType))

  if (!isMobileDesign || variants.length <= 1) {
    // No switcher needed — single product or non-mobile category
    return res.json(ApiResponse.success({ showSwitcher: false, variants: [] }, "No case switcher for this product type"))
  }

  const groupedVariants = new Map<string, any>()

  variants.forEach((v: any) => {
    if (!MOBILE_CASE_TYPES.has(v.caseType)) return

    // If deviceModel is specified, prefer the variant that matches the deviceModel
    const matchesDevice = deviceModel
      ? v.deviceModels?.some((m: any) => (m._id || m).toString() === deviceModel.toString())
      : true

    if (!groupedVariants.has(v.caseType) || matchesDevice) {
      groupedVariants.set(v.caseType, { ...v, available: true })
    }
  })

  const result = Array.from(groupedVariants.values())

  // Sort: fixed order: dual → glass → metal → hard → soft → wallet
  const ORDER: Record<string, number> = { "dual-case": 0, "glass-case": 1, "metal-case": 2, "hard-case": 3, "soft-case": 4, "wallet-case": 5 }
  result.sort((a: any, b: any) => (ORDER[a.caseType] ?? 99) - (ORDER[b.caseType] ?? 99))

  res.json(ApiResponse.success({ showSwitcher: true, variants: result }, "Design variants retrieved"))
})

/**
 * GET /api/products/parse-name?name=<product+name>
 * Admin helper: given a product name, return the parsed designName, designSlug, caseType.
 * Call this in real-time from the admin form as the admin types the product name.
 */
export const parseProductNameAPI = asyncHandler(async (req: Request, res: Response) => {
  const name = (req.query.name as string || "").trim()
  if (!name) return res.json(ApiResponse.success(null, "No name provided"))

  const parsed = parseProductName(name)

  // Check if a product with this designSlug already exists in DB
  const existing = await Product.find({ designSlug: parsed.designSlug })
    .select("name caseType slug")
    .lean()

  res.json(ApiResponse.success({
    ...parsed,
    existingVariants: existing,   // so admin panel can show "Links to X existing products"
  }, "Parsed successfully"))
})

/**
 * POST /api/products/:id/generate-models
 * Auto-generates mockups and creates Product documents for newly selected phone models.
 * Named format: "<DeviceModel DisplayName> - <Cover Name>"
 * Linked by designSlug so the website product detail dropdown displays all sibling models.
 */
export const generateModelsForProduct = asyncHandler(async (req: any, res: Response, next: NextFunction) => {
  const { id } = req.params
  const { deviceModelIds, caseTypes } = req.body

  let rawIds: any[] = []
  if (Array.isArray(deviceModelIds)) {
    rawIds = deviceModelIds
  } else if (typeof deviceModelIds === "string") {
    try {
      rawIds = JSON.parse(deviceModelIds)
    } catch {
      rawIds = deviceModelIds.replace(/[\[\]"]/g, "").split(",")
    }
  }
  const modelIds = (Array.isArray(rawIds) ? rawIds : [rawIds])
    .map((id) => String(id).replace(/["'[\]\\]/g, "").trim())
    .filter((id) => mongoose.isValidObjectId(id))

  let rawCaseTypes: any[] = []
  if (Array.isArray(caseTypes)) {
    rawCaseTypes = caseTypes
  } else if (typeof caseTypes === "string") {
    try {
      rawCaseTypes = JSON.parse(caseTypes)
    } catch {
      rawCaseTypes = caseTypes.replace(/[\[\]"]/g, "").split(",")
    }
  }
  let targetCaseTypes = (Array.isArray(rawCaseTypes) ? rawCaseTypes : [rawCaseTypes])
    .map((ct) => String(ct).replace(/["'[\]\\]/g, "").trim())
    .filter(Boolean)

  if (!modelIds || modelIds.length === 0) {
    return next(new ApiError(400, "Please select at least one phone model to generate."))
  }

  const product = await Product.findById(id).populate("deviceModels").populate("images")
  if (!product) return next(new ApiError(404, "Product not found"))

  if (!targetCaseTypes || targetCaseTypes.length === 0) {
    targetCaseTypes = [product.caseType || "metal-case"]
  }

  const { generateSingleMockup, fetchAsBuffer } = await import("../workers/mockupWorker")
  const { uploadBuffer } = await import("../utils/upload")
  const { Image } = await import("../models/Image")
  const { DeviceModel } = await import("../models/DeviceModel")
  const { Design } = await import("../models/Design")
  const { Category } = await import("../models/Category")
  const { v4: uuid } = await import("uuid")
  const fs = await import("fs")

  // 1. Locate raw design artwork buffer
  let designBuffer: Buffer | null = null
  let designDoc: any = null

  if (req.file) {
    if (req.file.buffer) {
      designBuffer = req.file.buffer
    } else if (req.file.path && fs.existsSync(req.file.path)) {
      try {
        designBuffer = fs.readFileSync(req.file.path)
      } catch (e) {
        console.warn("Could not read req.file.path:", e)
      }
    }
  }

  if (!designBuffer) {
    // Try to find design doc from SKU prefix (<designId>-<brand>-<model>)
    const maybeDesignId = product.sku ? product.sku.split("-")[0] : null
    if (maybeDesignId && mongoose.isValidObjectId(maybeDesignId)) {
      designDoc = await Design.findById(maybeDesignId)
    }

    if (!designDoc && product.designSlug) {
      designDoc = await Design.findOne({
        $or: [
          { slug: product.designSlug },
          { title: new RegExp(`^${product.designSlug}$`, "i") }
        ]
      })
    }

    if (designDoc && designDoc.imageUrl) {
      try {
        designBuffer = await fetchAsBuffer(designDoc.imageUrl)
      } catch (e) {
        console.warn("Could not fetch designDoc.imageUrl:", e)
      }
    }

    // Fallback: use first image of product if designDoc not found
    if (!designBuffer && product.images && product.images.length > 0) {
      const firstImg = product.images[0] as any
      let firstImgUrl = firstImg?.url
      if (!firstImgUrl) {
        const imgDoc = await Image.findById(firstImg._id || firstImg)
        if (imgDoc?.url) firstImgUrl = imgDoc.url
      }
      if (firstImgUrl) {
        try {
          designBuffer = await fetchAsBuffer(firstImgUrl)
        } catch (e) {
          console.warn("Could not fetch product image for mockup:", e)
        }
      }
    }
  }

  if (!designBuffer) {
    return next(new ApiError(400, "Could not find design artwork for this product. Please upload the design artwork file."))
  }

  // 2. Extract clean cover / design name
  let cleanDesignName = product.name
  if (product.deviceModels && Array.isArray(product.deviceModels)) {
    for (const dm of product.deviceModels as any[]) {
      if (dm.displayName) {
        const escaped = dm.displayName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        cleanDesignName = cleanDesignName.replace(new RegExp(`\\b${escaped}\\b`, "gi"), "")
      }
      if (dm.name) {
        const escaped = dm.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        cleanDesignName = cleanDesignName.replace(new RegExp(`\\b${escaped}\\b`, "gi"), "")
      }
    }
  }
  // Strip case types (e.g. Metal Case, Dual Case) so they don't duplicate
  cleanDesignName = cleanDesignName
    .replace(/\b(dual|metal|glass|hard|soft|wallet)\s*case\b/gi, "")
    .replace(/^[-\s–—:|/]+|[-\s–—:|/]+$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim()

  if (!cleanDesignName) {
    const parsed = parseProductName(product.name)
    cleanDesignName = parsed.designName || product.name
  }

  const cleanBase = (product.designSlug || slugify(cleanDesignName))
    .toLowerCase()
    .replace(/-(dual|metal|glass|hard|soft|wallet)-case.*$/i, "")
    .replace(/-(iphone|samsung|galaxy|vivo|oppo|xiaomi)[\w-]*$/i, "")
    .replace(/-+$/, "")
    .trim()

  // Ensure current product has a clean designSlug
  if (!product.designSlug) {
    product.designSlug = `${cleanBase}-${product.caseType || "metal-case"}`
    await product.save()
  }

  const CASE_TYPE_LABELS: Record<string, string> = {
    "dual-case": "Dual Case",
    "metal-case": "Metal Case",
    "glass-case": "Glass Case",
    "hard-case": "Hard Case",
    "soft-case": "Soft Case",
    "wallet-case": "Wallet Case",
  }

  const createdProducts: any[] = []
  const failedModels: string[] = []

  // 3. Process each case type & phone model
  for (const caseType of targetCaseTypes) {
    const caseLabel = CASE_TYPE_LABELS[caseType] || "Cover"
    const targetDesignSlug = `${cleanBase}-${caseType}`

    // Resolve matching category for this caseType
    let targetCategory = product.category
    const matchingCat = await Category.findOne({ slug: caseType })
    if (matchingCat) targetCategory = matchingCat._id

    for (const modelId of modelIds) {
      await new Promise((resolve) => setImmediate(resolve))

      const phoneModel = await DeviceModel.findById(modelId).populate("brand")
      if (!phoneModel) {
        failedModels.push(`Model not found (${modelId})`)
        continue
      }

      if (!phoneModel.templates || phoneModel.templates.length === 0) {
        failedModels.push(`${phoneModel.displayName} has no mockup templates configured`)
        continue
      }

      try {
        const generatedImageIds: any[] = []
        for (const template of phoneModel.templates) {
          if (!template.printArea) continue
          await new Promise((resolve) => setImmediate(resolve))

          const buffer = await generateSingleMockup(
            designBuffer,
            template.templateImageUrl,
            template.printArea,
            template.cameraArea,
            template.blendMode || "multiply",
            template.overlayImageUrl
          )
          const filename = `mockups/bulk/${phoneModel._id}-${template.id}-${uuid()}.webp`
          const url = await uploadBuffer(filename, buffer, "image/webp")
          const imgDoc = await Image.create({
            filename: filename.split("/").pop(),
            contentType: "image/webp",
            size: buffer.length,
            url,
          })
          generatedImageIds.push(imgDoc._id)
        }

        if (generatedImageIds.length === 0) {
          failedModels.push(`${phoneModel.displayName} has no valid printArea in templates`)
          continue
        }

        const brandName = (phoneModel.brand as any)?.name || "GENERIC"
        const designPrefix = designDoc ? designDoc._id.toString() : product.sku ? product.sku.split("-")[0] : "PSS"
        const sku = `${designPrefix}-${brandName}-${phoneModel.name}-${caseType}`.replace(/\s+/g, "-").toUpperCase()

        // Clean target product name: e.g. "iPhone 17 Pro - Blorng - Dual Case"
        const targetProductName = `${phoneModel.displayName || phoneModel.name} - ${cleanDesignName} - ${caseLabel}`

        // Check if this model & caseType is the SOURCE product itself
        const isSourceProduct =
          String(product.caseType) === String(caseType) &&
          (product.deviceModels || []).some((dm: any) => String(dm._id || dm) === String(phoneModel._id))

        let targetProduct: any
        if (isSourceProduct) {
          product.name = targetProductName
          product.sku = sku.toUpperCase()
          product.deviceModels = [phoneModel._id]
          product.caseType = caseType as any
          product.designSlug = targetDesignSlug
          product.category = targetCategory
          for (const imgId of generatedImageIds) {
            if (!product.images.some((im: any) => String(im._id || im) === String(imgId))) {
              product.images.push(imgId)
            }
          }
          await product.save()
          targetProduct = product
        } else {
          // Dedicated sibling product: find or create EXCLUDING the source product
          let sibling = await Product.findOne({
            _id: { $ne: product._id },
            $or: [
              { sku: sku.toUpperCase() },
              { designSlug: targetDesignSlug, deviceModels: phoneModel._id },
            ],
          })

          if (sibling) {
            sibling.name = targetProductName
            sibling.slug = sku.toLowerCase()
            sibling.shortDescription = product.shortDescription || ""
            sibling.description = product.description || `Premium ${caseLabel} for ${phoneModel.displayName} featuring ${cleanDesignName}`
            sibling.price = product.price || 499
            sibling.comparePrice = product.comparePrice || 999
            sibling.category = targetCategory
            sibling.brand = phoneModel.brand?._id || phoneModel.brand || product.brand
            sibling.deviceModels = [phoneModel._id]
            sibling.isActive = true
            sibling.status = "active"
            sibling.stock = product.stock || 10
            sibling.sku = sku.toUpperCase()
            sibling.caseType = caseType as any
            sibling.designSlug = targetDesignSlug
            sibling.tags = product.tags || []
            for (const imgId of generatedImageIds) {
              if (!sibling.images.some((im: any) => String(im._id || im) === String(imgId))) {
                sibling.images.push(imgId)
              }
            }
            await sibling.save()
            targetProduct = sibling
          } else {
            targetProduct = await Product.create({
              name: targetProductName,
              slug: sku.toLowerCase(),
              shortDescription: product.shortDescription || "",
              description: product.description || `Premium ${caseLabel} for ${phoneModel.displayName} featuring ${cleanDesignName}`,
              price: product.price || 499,
              comparePrice: product.comparePrice || 999,
              category: targetCategory,
              brand: phoneModel.brand?._id || phoneModel.brand || product.brand,
              deviceModels: [phoneModel._id],
              isActive: true,
              status: "active",
              stock: product.stock || 10,
              sku: sku.toUpperCase(),
              caseType: caseType as any,
              designSlug: targetDesignSlug,
              tags: product.tags || [],
              images: generatedImageIds,
            })
          }
        }

        createdProducts.push(targetProduct)
      } catch (err: any) {
        console.error(`Error generating mockup for model ${phoneModel.displayName} (${caseType}):`, err)
        failedModels.push(`${phoneModel.displayName} (${caseLabel}): ${err.message}`)
      }
    }
  }

  if (createdProducts.length === 0) {
    return next(new ApiError(400, `Could not generate any mockups: ${failedModels.join(", ") || "No valid templates found for selected models."}`))
  }

  res.json(
    ApiResponse.success(
      {
        createdCount: createdProducts.length,
        products: createdProducts,
        failed: failedModels,
      },
      `Generated mockups and products for ${createdProducts.length} model(s).`
    )
  )
})

