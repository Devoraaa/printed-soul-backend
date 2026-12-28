import { Request, Response, NextFunction } from "express"
import { Cart } from "../models/Cart"
import { Product } from "../models/Product"
import { ApiError } from "../api/ApiError"
import { ApiResponse } from "../api/ApiResponse"
import { asyncHandler } from "../api/asyncHandler"
import { resolveCustomDesignTarget, cleanupTempCustomFiles, sanitizeCustomDesign } from "./customDesignController"

export const getCart = asyncHandler(async (req: any, res: Response) => {
  const cart = await Cart.findOne({ user: req.user.id })
    .populate({ path: "items.product", select: "name price stock images isActive slug" })

  if (!cart) return res.json(ApiResponse.success({ items: [], totalAmount: 0 }, "Cart is empty"))
  res.json(ApiResponse.success(cart, "Cart retrieved"))
})

export const addToCart = asyncHandler(async (req: any, res: Response, next: NextFunction) => {
  const { productId, quantity = 1, isCustom, customDesign } = req.body

  let cart = await Cart.findOne({ user: req.user.id })
  if (!cart) cart = new Cart({ user: req.user.id, items: [] })

  if (isCustom && customDesign) {
    if (!customDesign.tempFilename || !customDesign.targetId || !customDesign.productType) {
      return next(new ApiError(400, "Incomplete custom design details"))
    }

    // Resolve price & name securely from DB (never trust price from client)
    const { price: resolvedPrice, name: resolvedName } = await resolveCustomDesignTarget(customDesign)
    const parsedQuantity = Math.max(1, parseInt(quantity, 10) || 1)

    cart.items.push({
      isCustom: true,
      name: resolvedName,
      customDesign: sanitizeCustomDesign(customDesign),
      quantity: parsedQuantity,
      price: resolvedPrice,
    })

    await cart.save()
    return res.json(ApiResponse.success(cart, "Custom item added to cart"))
  }

  // Standard catalog product flow
  const product = await Product.findById(productId)
  if (!product || !product.isActive) return next(new ApiError(404, "Product not found"))
  if (product.stock < quantity) return next(new ApiError(400, `Only ${product.stock} in stock`))

  const existingIndex = cart.items.findIndex((i) => i.product && i.product.toString() === productId)

  if (existingIndex > -1) {
    const newQty = cart.items[existingIndex].quantity + parseInt(quantity)
    if (newQty > product.stock) return next(new ApiError(400, `Only ${product.stock} in stock`))
    cart.items[existingIndex].quantity = newQty
  } else {
    cart.items.push({ product: productId, quantity: parseInt(quantity), price: product.price })
  }

  await cart.save()
  res.json(ApiResponse.success(cart, "Item added to cart"))
})

export const updateCartItem = asyncHandler(async (req: any, res: Response, next: NextFunction) => {
  const { productId, itemId, quantity } = req.body
  const targetId = itemId || productId

  const cart = await Cart.findOne({ user: req.user.id })
  if (!cart) return next(new ApiError(404, "Cart not found"))

  const idx = cart.items.findIndex(
    (i) => i._id?.toString() === targetId || (i.product && i.product.toString() === targetId)
  )
  if (idx === -1) return next(new ApiError(404, "Item not in cart"))

  if (quantity <= 0) {
    cart.items.splice(idx, 1)
  } else {
    const item = cart.items[idx]
    if (!item.isCustom && item.product) {
      const product = await Product.findById(item.product)
      if (product && quantity > product.stock) return next(new ApiError(400, `Only ${product.stock} in stock`))
    }
    cart.items[idx].quantity = quantity
  }

  await cart.save()
  res.json(ApiResponse.success(cart, "Cart updated"))
})

export const removeFromCart = asyncHandler(async (req: any, res: Response, next: NextFunction) => {
  const cart = await Cart.findOne({ user: req.user.id })
  if (!cart) return next(new ApiError(404, "Cart not found"))

  const targetId = req.params.productId
  const removedItems = cart.items.filter(
    (i) => i._id?.toString() === targetId || (i.product && i.product.toString() === targetId)
  )
  cart.items = cart.items.filter(
    (i) => i._id?.toString() !== targetId && (!i.product || i.product.toString() !== targetId)
  )
  await cart.save()

  for (const item of removedItems) {
    if (item.isCustom && item.customDesign) {
      cleanupTempCustomFiles(item.customDesign.tempFilename, item.customDesign.previewFilename).catch(() => {})
    }
  }

  res.json(ApiResponse.success(cart, "Item removed from cart"))
})

export const clearCart = asyncHandler(async (req: any, res: Response) => {
  const cart = await Cart.findOne({ user: req.user.id })
  if (cart) {
    const customItems = cart.items.filter((i) => i.isCustom && i.customDesign)
    cart.items = []
    await cart.save()
    for (const item of customItems) {
      cleanupTempCustomFiles(item.customDesign?.tempFilename, item.customDesign?.previewFilename).catch(() => {})
    }
  }
  res.json(ApiResponse.success({}, "Cart cleared"))
})
