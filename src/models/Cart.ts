import mongoose, { Schema, Document } from "mongoose"

export interface ICustomDesignCart {
  tempFilename: string
  originalName: string
  mimeType: string
  size: number
  previewFilename?: string
  previewUrl?: string
  productType: "phone-cover" | "2d-product" | "upload-only"
  categoryName?: string
  targetId?: string
  targetName?: string
  caseType?: string
}

export interface ICartItem {
  _id?: mongoose.Types.ObjectId
  product?: mongoose.Types.ObjectId
  isCustom?: boolean
  name?: string
  customDesign?: ICustomDesignCart
  quantity: number
  price: number
}

export interface ICart extends Document {
  user: mongoose.Types.ObjectId
  items: ICartItem[]
  totalAmount: number
  updatedAt: Date
}

const cartItemSchema = new Schema<ICartItem>({
  product: { type: Schema.Types.ObjectId, ref: "Product", required: false },
  isCustom: { type: Boolean, default: false },
  name: { type: String },
  customDesign: {
    tempFilename: { type: String },
    originalName: { type: String },
    mimeType: { type: String },
    size: { type: Number },
    previewFilename: { type: String },
    previewUrl: { type: String },
    productType: { type: String, enum: ["phone-cover", "2d-product", "upload-only"] },
    categoryName: { type: String },
    targetId: { type: String },
    targetName: { type: String },
    caseType: { type: String },
  },
  quantity: { type: Number, required: true, min: 1, default: 1 },
  price: { type: Number, required: true, min: 0 },
})

const cartSchema = new Schema<ICart>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    items: [cartItemSchema],
    totalAmount: { type: Number, default: 0 },
  },
  { timestamps: true }
)

// Auto-calculate total before save
cartSchema.pre("save", function (next) {
  this.totalAmount = this.items.reduce((sum, item) => sum + item.price * item.quantity, 0)
  next()
})

export const Cart = mongoose.model<ICart>("Cart", cartSchema)