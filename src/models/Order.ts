import mongoose, { Schema, Document } from "mongoose"

export interface IAddress {
  label: string
  fullName: string
  phone: string
  street: string
  city: string
  state: string
  pincode: string
  country: string
  isDefault: boolean
}

export interface ICustomDesignOrder {
  imageId?: mongoose.Types.ObjectId
  imageUrl?: string
  previewUrl?: string
  tempFilename?: string
  previewFilename?: string
  originalName?: string
  mimeType?: string
  size?: number
  productType?: "phone-cover" | "2d-product" | "upload-only"
  categoryName?: string
  targetId?: string
  targetName?: string
  caseType?: string
}
export interface IOrderItem {
  product?: mongoose.Types.ObjectId
  isCustom?: boolean
  name: string
  price: number
  quantity: number
  image?: string
  customDesign?: ICustomDesignOrder
}

export type OrderStatus = "pending" | "processing" | "packed" | "shipped" | "delivered" | "cancelled"
export type PaymentMethod = "payu"
export type PaymentStatus = "pending" | "paid" | "failed" | "refunded"

export interface IOrder extends Document {
  orderNumber: string
  user: mongoose.Types.ObjectId
  items: IOrderItem[]
  shippingAddress: IAddress
  paymentMethod: PaymentMethod
  paymentStatus: PaymentStatus
  payuTxnId?: string
  payuMihpayId?: string
  razorpayOrderId?: string
  razorpayPaymentId?: string
  razorpaySignature?: string
  itemsTotal: number
  shippingCharge: number
  totalAmount: number
  status: OrderStatus
  statusHistory: { status: OrderStatus; timestamp: Date; note?: string }[]
  trackingNumber?: string
  courierPartner?: string
  trackingUrl?: string
  estimatedDelivery?: Date
  notes?: string
  cancelReason?: string
  createdAt: Date
  updatedAt: Date
}

const addressSchema = new Schema<IAddress>(
  {
    label: { type: String, default: "Home" },
    fullName: { type: String, required: true },
    phone: { type: String, required: true },
    street: { type: String, required: true },
    city: { type: String, required: true },
    state: { type: String, required: true },
    pincode: { type: String, required: true },
    country: { type: String, default: "India" },
    isDefault: { type: Boolean, default: false },
  },
  { _id: false }
)

const orderItemSchema = new Schema<IOrderItem>(
  {
    product: { type: Schema.Types.ObjectId, ref: "Product", required: false },
    isCustom: { type: Boolean, default: false },
    name: { type: String, required: true },
    price: { type: Number, required: true },
    quantity: { type: Number, required: true, min: 1 },
    image: { type: String },
    customDesign: {
      imageId: { type: Schema.Types.ObjectId, ref: "Image" },
      imageUrl: { type: String },
      previewUrl: { type: String },
      tempFilename: { type: String },
      previewFilename: { type: String },
      originalName: { type: String },
      mimeType: { type: String },
      size: { type: Number },
      productType: { type: String },
      categoryName: { type: String },
      targetId: { type: String },
      targetName: { type: String },
      caseType: { type: String },
    },
  },
  { _id: false }
)

const orderSchema = new Schema<IOrder>(
  {
    orderNumber: { type: String, unique: true },
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    items: [orderItemSchema],
    shippingAddress: { type: addressSchema, required: true },
    paymentMethod: { type: String, enum: ["payu"], default: "payu" },
    paymentStatus: { type: String, enum: ["pending", "paid", "failed", "refunded"], default: "pending" },
    payuTxnId: { type: String },
    payuMihpayId: { type: String },
    razorpayOrderId: { type: String },
    razorpayPaymentId: { type: String },
    razorpaySignature: { type: String },
    itemsTotal: { type: Number, required: true },
    shippingCharge: { type: Number, default: 0 },
    totalAmount: { type: Number, required: true },
    status: {
      type: String,
      enum: ["pending", "processing", "packed", "shipped", "delivered", "cancelled"],
      default: "pending",
      index: true,
    },
    statusHistory: [
      {
        status: { type: String },
        timestamp: { type: Date, default: Date.now },
        note: { type: String },
      },
    ],
    trackingNumber: { type: String },
    courierPartner: { type: String, default: "Delhivery" },
    trackingUrl: { type: String },
    estimatedDelivery: { type: Date },
    notes: { type: String },
    cancelReason: { type: String },
  },
  { timestamps: true }
)

// Auto-generate order number before save
orderSchema.pre("save", async function (next) {
  if (!this.orderNumber) {
    const count = await mongoose.model("Order").countDocuments()
    this.orderNumber = `PSS-${String(count + 1).padStart(6, "0")}`
  }
  // Push initial status to history
  if (this.isNew) {
    this.statusHistory.push({ status: this.status, timestamp: new Date() })
  }
  next()
})

export const Order = mongoose.model<IOrder>("Order", orderSchema)
