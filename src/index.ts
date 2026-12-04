import express, { Express, Request, Response } from "express"
import dotenv from "dotenv"
import cors from "cors"
import helmet from "helmet"
import morgan from "morgan"
import cookieParser from "cookie-parser"
import rateLimit from "express-rate-limit"

import path from "path"
import fs from "fs"
dotenv.config({ path: path.resolve(__dirname, "../.env") }) // Reload env configuration instantly now

import { connectDB } from "./config/db"
import { errorHandler } from "./middlewares/errorHandler"
import { logger } from "./utils/logger"

// Routes
import authRoutes from "./routes/authRoutes"
import productRoutes from "./routes/productRoutes"
import orderRoutes from "./routes/orderRoutes"
import cartRoutes from "./routes/cartRoutes"
import catalogRoutes from "./routes/catalogRoutes"
import userRoutes from "./routes/userRoutes"
import adminRoutes from "./routes/adminRoutes"
import imageRoutes from "./routes/imageRoutes"
import automationRoutes from "./routes/automationRoutes"
import bannerRoutes from "./routes/bannerRoutes"
import botRoutes from "./routes/botRoutes"
import socialPostRoutes from "./routes/socialPostRoutes"
import sitemapRoutes from "./routes/sitemapRoutes"
import contactRoutes from "./routes/contactRoutes"
import customDesignRoutes from "./routes/customDesignRoutes"
// Initialize background workers
import "./workers/mockupWorker"

// Connect to MongoDB
if (process.env.MONGODB_URI) {
  connectDB()
} else {
  logger.warn("MONGODB_URI not set — skipping database connection")
}

const app: Express = express()
app.set("trust proxy", 1)
const port = process.env.PORT || 5000

// ── Security ──────────────────────────────────────────────────────────────
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }))

app.use(cors((req, callback) => {
  const allowed = [
    "http://localhost:5173",   // frontend dev
    "http://localhost:5174",   // admin dev
    "http://localhost:5175",
    "http://localhost:5176",
    "http://localhost:5177",
    "http://localhost:5178",
    "http://localhost:5179",
    process.env.CLIENT_URL,    // frontend VPS
    process.env.ADMIN_URL,     // admin VPS
  ].filter(Boolean) as string[]

  const origin = req.headers.origin as string

  // 1. Explicitly allow PayU callback redirect (which sends 'null' origin)
  if (req.path === "/api/orders/payu/callback") {
    return callback(null, { origin: true, credentials: true })
  }

  // 2. Allow whitelisted origins and server-to-server requests
  if (!origin || allowed.includes(origin)) {
    return callback(null, { origin: true, credentials: true })
  }

  // 3. Reject others cleanly (returns 403/CORS block in browser instead of 500 Server Error)
  return callback(null, { origin: false })
}))

// General rate limiter
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 200, message: "Too many requests" })
app.use("/api", limiter)

// Stricter limiter for auth
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, message: "Too many auth attempts" })
app.use("/api/auth/login", authLimiter)
app.use("/api/auth/register", authLimiter)

// ── Body Parsing ──────────────────────────────────────────────────────────
app.use(express.json({ limit: "10mb" }))
app.use(express.urlencoded({ extended: true, limit: "10mb" }))
app.use(cookieParser())

// ── Logging ───────────────────────────────────────────────────────────────
if (process.env.NODE_ENV !== "test") {
  app.use(morgan("combined", { stream: { write: (msg) => logger.http(msg.trim()) } }))
}

// ── Static Files ──────────────────────────────────────────────────────────
const uploadStaticDir = process.env.STORAGE_PATH || (fs.existsSync("/var/www/storage/uploads") ? "/var/www/storage/uploads" : path.join(__dirname, "../public/uploads"))
app.use("/uploads", express.static(uploadStaticDir))

// ── Health Check ──────────────────────────────────────────────────────────
app.get("/api/health", (req: Request, res: Response) => {
  res.json({ status: "ok", message: "Printed Soul Store API is running", timestamp: new Date() })
})

// ── API Routes ────────────────────────────────────────────────────────────
app.use("/api/auth", authRoutes)
app.use("/api/products", productRoutes)
app.use("/api/orders", orderRoutes)
app.use("/api/cart", cartRoutes)
app.use("/api/catalog", catalogRoutes)
app.use("/api/user", userRoutes)
app.use("/api/admin", adminRoutes)
app.use("/api/admin/automation", automationRoutes)
app.use("/api/images", imageRoutes)
app.use("/api/banners", bannerRoutes)
app.use("/api/bot", botRoutes)
app.use("/api/social-posts", socialPostRoutes)
app.use("/api/contact", contactRoutes)
app.use("/api", sitemapRoutes)
app.use("/", sitemapRoutes)
app.use("/api/custom", customDesignRoutes)

// ── 404 ───────────────────────────────────────────────────────────────────
app.use("*", (req: Request, res: Response) => {
  res.status(404).json({ success: false, message: `Route ${req.originalUrl} not found` })
})

// ── Global Error Handler ──────────────────────────────────────────────────
app.use(errorHandler)

// ── Start Server ──────────────────────────────────────────────────────────
app.listen(port, () => {
  logger.info(`🚀 Printed Soul Store API running on port ${port}`)
  logger.info(`📦 Environment: ${process.env.NODE_ENV || "development"}`)
})

export default app
