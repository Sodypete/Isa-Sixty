import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { initializeApp, getApps, getApp } from "firebase/app";
import { getFirestore, doc, getDoc, setDoc, updateDoc, collection, getDocs, query, orderBy, limit } from "firebase/firestore";
import defaultFirebaseConfig from "./firebase-applet-config.json" assert { type: "json" };
import { sendOrderEmails, getOrCreateSpreadsheet, appendOrderToSheet, createCalendarEvent } from "./src/google-api.ts";
import { resolveCatalogItem, ResolvedCatalogItem } from "./src/menu-catalog.ts";

/**
 * Initialize Firebase on the server-side using the same applet configuration
 * (with optional env overrides for external deployments such as Hostinger).
 */
const firebaseConfig = {
  ...defaultFirebaseConfig,
  apiKey: process.env.VITE_FIREBASE_API_KEY || process.env.FIREBASE_API_KEY || defaultFirebaseConfig.apiKey,
  authDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN || process.env.FIREBASE_AUTH_DOMAIN || defaultFirebaseConfig.authDomain,
  projectId: process.env.VITE_FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID || defaultFirebaseConfig.projectId,
  storageBucket: process.env.VITE_FIREBASE_STORAGE_BUCKET || process.env.FIREBASE_STORAGE_BUCKET || defaultFirebaseConfig.storageBucket,
  messagingSenderId: process.env.VITE_FIREBASE_MESSAGING_SENDER_ID || process.env.FIREBASE_MESSAGING_SENDER_ID || defaultFirebaseConfig.messagingSenderId,
  appId: process.env.VITE_FIREBASE_APP_ID || process.env.FIREBASE_APP_ID || defaultFirebaseConfig.appId,
};

const firebaseApp = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
const db = getFirestore(firebaseApp);

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Support parsing JSON body requests (order submissions and admin settings)
  app.use(express.json());

  // In-memory fallback stores if Firestore is not provisioned
  let memSettings: { accessToken: string | null; email: string | null; expiresAt: number | null; spreadsheetId: string | null } = {
    accessToken: null,
    email: null,
    expiresAt: null,
    spreadsheetId: null
  };
  const memOrders: any[] = [];

  // Circuit-breaker for Firestore when unprovisioned/unreachable in Node.js:
  // Firebase Web SDK's setDoc/updateDoc queue offline writes indefinitely without rejecting.
  let firestoreOfflineUntil = 0;
  let firestoreCheckedAt = 0;

  function stripUndefined<T>(obj: T): T {
    return JSON.parse(JSON.stringify(obj));
  }

  async function runFirestoreOp<T>(op: () => Promise<T>, timeoutMs = 1500, isWrite = false): Promise<T> {
    if (Date.now() < firestoreOfflineUntil) {
      throw new Error("Firestore temporarily bypassed (offline)");
    }

    // Before queuing any write, verify Firestore is reachable via a read so the SDK doesn't
    // open an endless background Write retry stream if the database isn't provisioned.
    if (isWrite && Date.now() - firestoreCheckedAt > 60_000) {
      await runFirestoreOp(() => getDoc(doc(db, "settings", "google_workspace")), timeoutMs, false);
      firestoreCheckedAt = Date.now();
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        op(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Firestore operation timed out")), timeoutMs);
        })
      ]);
      firestoreCheckedAt = Date.now();
      return result;
    } catch (err: any) {
      const msg = String(err?.message || err || "");
      if (
        msg.includes("timed out") ||
        msg.includes("offline") ||
        msg.includes("UNAVAILABLE") ||
        msg.includes("NOT_FOUND") ||
        msg.includes("PERMISSION_DENIED") ||
        err?.code === "not-found" ||
        err?.code === "unavailable"
      ) {
        firestoreOfflineUntil = Date.now() + 5 * 60_000;
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Helper function to check and retrieve the Google Access Token from Firestore (with memory fallback).
   */
  async function getGoogleToken() {
    if (memSettings.accessToken && memSettings.expiresAt) {
      const isMemExpired = Date.now() + 5 * 60 * 1000 > memSettings.expiresAt;
      if (!isMemExpired) {
        return {
          accessToken: memSettings.accessToken,
          email: memSettings.email,
          spreadsheetId: memSettings.spreadsheetId || null
        };
      }
    }

    try {
      const docRef = doc(db, "settings", "google_workspace");
      const docSnap = await runFirestoreOp(() => getDoc(docRef));
      if (!docSnap.exists()) {
        return null;
      }
      const data = docSnap.data();
      if (!data.accessToken || !data.expiresAt) return null;
      
      const isExpired = Date.now() + 5 * 60 * 1000 > data.expiresAt;
      if (isExpired) return null;
      
      return {
        accessToken: data.accessToken,
        email: data.email,
        spreadsheetId: data.spreadsheetId || null
      };
    } catch (e) {
      return null;
    }
  }

  /**
   * Helper function to execute the Google Workspace synchronization flow.
   * Books event to Sheets, records to Calendar, and emails via Gmail.
   */
  async function syncOrderToWorkspace(accessToken: string, orderDetails: any, cachedSpreadsheetId: string | null) {
    // A. Resolve or create the Google Spreadsheet
    const sheetId = await getOrCreateSpreadsheet(accessToken, cachedSpreadsheetId, async (newId) => {
      memSettings.spreadsheetId = newId;
      try {
        const docRef = doc(db, "settings", "google_workspace");
        await runFirestoreOp(() => setDoc(docRef, { spreadsheetId: newId }, { merge: true }), 1500, true);
      } catch (e) {
        // Fallback handled
      }
    });

    // B. Append order details to Sheet
    await appendOrderToSheet(accessToken, sheetId, {
      id: orderDetails.id,
      categories: orderDetails.categories || "",
      quantities: orderDetails.quantities || "",
      items: orderDetails.items || "",
      amountPaid: Number(orderDetails.amountPaid) || 0,
      paymentStatus: orderDetails.paymentStatus || "PENDING",
      dateOrdered: orderDetails.dateOrdered || new Date().toISOString().split("T")[0],
      timeOrdered: orderDetails.timeOrdered || "12:00",
      orderDate: orderDetails.orderDate || "",
      orderTime: orderDetails.orderTime || ""
    });

    // C. Book Event on Google Calendar
    await createCalendarEvent(accessToken, {
      id: orderDetails.id,
      customerName: orderDetails.customerName,
      items: orderDetails.items,
      orderDate: orderDetails.orderDate,
      orderTime: orderDetails.orderTime,
      orderType: orderDetails.orderType,
      deliveryAddress: orderDetails.deliveryAddress,
      interacRefNumber: orderDetails.interacRefNumber,
      specialInstructions: orderDetails.specialInstructions,
      isChicagoLocalPickup: orderDetails.isChicagoLocalPickup,
      pickupAddressNote: orderDetails.pickupAddressNote
    });

    // D. Dispatch customer receipt & owner notice via Gmail
    await sendOrderEmails(accessToken, orderDetails);
  }

  // API Route: Checks active Owner Google Connection Status
  app.get("/api/admin/status", async (req, res) => {
    try {
      const docRef = doc(db, "settings", "google_workspace");
      const docSnap = await runFirestoreOp(() => getDoc(docRef));
      if (!docSnap.exists()) {
        return res.json({ 
          connected: !!(memSettings.accessToken && memSettings.expiresAt && Date.now() < memSettings.expiresAt), 
          email: memSettings.email || null, 
          expiresAt: memSettings.expiresAt || null, 
          spreadsheetId: memSettings.spreadsheetId || null 
        });
      }
      const data = docSnap.data();
      const connected = data.accessToken && data.expiresAt && Date.now() < data.expiresAt;
      res.json({
        connected: !!connected,
        email: data.email || null,
        expiresAt: data.expiresAt || null,
        spreadsheetId: data.spreadsheetId || null
      });
    } catch (error: any) {
      res.json({ 
        connected: !!(memSettings.accessToken && memSettings.expiresAt && Date.now() < memSettings.expiresAt), 
        email: memSettings.email || null, 
        expiresAt: memSettings.expiresAt || null, 
        spreadsheetId: memSettings.spreadsheetId || null 
      });
    }
  });

  // API Route: Saves Google Access Token securely to Firestore from Owner Sign-In
  app.post("/api/admin/save-token", async (req, res) => {
    try {
      const { accessToken, email, expiresAt } = req.body;
      memSettings.accessToken = accessToken;
      memSettings.email = email;
      memSettings.expiresAt = expiresAt;
      if (req.body.spreadsheetId) memSettings.spreadsheetId = req.body.spreadsheetId;

      try {
        const docRef = doc(db, "settings", "google_workspace");
        await runFirestoreOp(() => setDoc(docRef, {
          accessToken,
          email,
          expiresAt,
          spreadsheetId: req.body.spreadsheetId || null
        }, { merge: true }), 1500, true);
      } catch (e) {
        // Fallback stored in memory
      }
      res.json({ status: "ok" });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // API Route: Disconnects the linked Workspace Google connection
  app.post("/api/admin/disconnect", async (req, res) => {
    try {
      memSettings.accessToken = null;
      memSettings.email = null;
      memSettings.expiresAt = null;

      try {
        const docRef = doc(db, "settings", "google_workspace");
        await runFirestoreOp(() => setDoc(docRef, {
          accessToken: null,
          email: null,
          expiresAt: null
        }, { merge: true }), 1500, true);
      } catch (e) {
        // Fallback updated
      }
      res.json({ status: "ok" });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // API Route: Returns recent 50 order logs and their sync status
  app.get("/api/admin/orders", async (req, res) => {
    try {
      const ordersRef = collection(db, "orders");
      const q = query(ordersRef, orderBy("createdAt", "desc"), limit(50));
      const querySnapshot = await runFirestoreOp(() => getDocs(q));
      const orders: any[] = [];
      querySnapshot.forEach((docSnap) => {
        orders.push(docSnap.data());
      });
      res.json({ orders });
    } catch (error: any) {
      // Fallback to in-memory orders if Firestore is not provisioned or index missing
      const sorted = [...memOrders].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      res.json({ orders: sorted.slice(0, 50) });
    }
  });

  // API Route: Allows owner to manually re-sync failed orders
  app.post("/api/admin/sync-order", async (req, res) => {
    try {
      const { orderId } = req.body;
      let orderData: any = memOrders.find(o => o.id === orderId) || null;
      const orderDocRef = doc(db, "orders", orderId);

      if (!orderData) {
        try {
          const orderSnap = await runFirestoreOp(() => getDoc(orderDocRef));
          if (orderSnap.exists()) {
            orderData = orderSnap.data();
          }
        } catch (e) {
          // Fallback already checked memOrders
        }
      }

      if (!orderData) {
        return res.status(404).json({ error: "Order not found" });
      }
      
      const tokenInfo = await getGoogleToken();
      if (!tokenInfo) {
        return res.status(400).json({ error: "Google Workspace credentials are offline or expired. Please re-authenticate first." });
      }

      await syncOrderToWorkspace(tokenInfo.accessToken, orderData, tokenInfo.spreadsheetId);

      const memIdx = memOrders.findIndex(o => o.id === orderId);
      if (memIdx !== -1) {
        memOrders[memIdx].syncStatus = "synced";
        memOrders[memIdx].syncedAt = Date.now();
        memOrders[memIdx].syncError = null;
      }

      try {
        await runFirestoreOp(() => updateDoc(orderDocRef, {
          syncStatus: "synced",
          syncedAt: Date.now(),
          syncError: null
        }), 1500, true);
      } catch (e) {}

      res.json({ status: "ok" });
    } catch (error: any) {
      console.error("Manual Workspace sync failed:", error);
      res.status(500).json({ error: error.message });
    }
  });

  interface VerifiedLineItem extends ResolvedCatalogItem {
    quantity: number;
    lineTotal: number;
  }

  // Helper: Validates cart items/quantities against authoritative catalog and recomputes
  // all subtotals, shipping/delivery fees, totals, and Chicago local pickup logic on the server.
  function validateAndBuildServerOrder(rawBody: any): { error?: string; order?: any } {
    if (!rawBody || typeof rawBody !== "object") {
      return { error: "Invalid request payload." };
    }

    const customerName = typeof rawBody.customerName === "string" ? rawBody.customerName.trim().slice(0, 120) : "";
    const customerEmail = typeof rawBody.customerEmail === "string" ? rawBody.customerEmail.trim().slice(0, 160) : "";
    const customerPhone = typeof rawBody.customerPhone === "string" ? rawBody.customerPhone.trim().slice(0, 40) : "";

    if (!customerName) return { error: "Customer name is required." };
    if (!customerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
      return { error: "A valid customer email is required." };
    }
    if (!customerPhone) return { error: "Customer phone number is required." };

    if (!Array.isArray(rawBody.cartItems) || rawBody.cartItems.length === 0) {
      return { error: "Order must include at least one valid menu item." };
    }
    if (rawBody.cartItems.length > 100) {
      return { error: "Too many line items in a single order." };
    }

    // Aggregate quantities per item ID and verify against authoritative menu catalog
    const qtyById = new Map<string, number>();
    for (const entry of rawBody.cartItems) {
      if (!entry || typeof entry !== "object" || typeof entry.id !== "string") {
        return { error: "Malformed cart item entry." };
      }
      const catalogItem = resolveCatalogItem(entry.id);
      if (!catalogItem) {
        return { error: `Unknown menu item ID: ${entry.id}` };
      }
      const qty = Number(entry.quantity);
      if (!Number.isInteger(qty) || qty < 1 || qty > 500) {
        return { error: `Invalid quantity for ${catalogItem.name}. Must be an integer between 1 and 500.` };
      }
      const combined = (qtyById.get(catalogItem.id) || 0) + qty;
      if (combined > 500) {
        return { error: `Total quantity for ${catalogItem.name} exceeds limit (500).` };
      }
      qtyById.set(catalogItem.id, combined);
    }

    const verifiedItems: VerifiedLineItem[] = [];
    for (const [id, quantity] of qtyById.entries()) {
      const catalogItem = resolveCatalogItem(id)!;
      const lineTotal = Math.round(catalogItem.price * quantity * 100) / 100;
      verifiedItems.push({
        ...catalogItem,
        quantity,
        lineTotal
      });
    }

    const isChinChinOnly = verifiedItems.every((item) => item.id.startsWith("chops-chin-chin"));
    const subtotal = Math.round(verifiedItems.reduce((sum, item) => sum + item.lineTotal, 0) * 100) / 100;

    const currencySuffix = isChinChinOnly ? "" : " CAD";
    const itemsText = verifiedItems
      .map(
        (item) =>
          `- ${item.name} (${item.unit}) x ${item.quantity} : $${item.lineTotal.toFixed(2)}${currencySuffix}`
      )
      .join("\n");
    const categories = verifiedItems.map((item) => item.category).join(", ");
    const quantities = verifiedItems.map((item) => item.quantity).join(", ");
    const itemsList = verifiedItems.map((item) => `${item.name} (x${item.quantity})`).join(", ");

    const now = new Date();
    const dateOrdered = now.toISOString().split("T")[0];
    const timeOrdered = now.toTimeString().split(" ")[0].substring(0, 5);

    const safeOrderIdPrefix = isChinChinOnly ? "ISC-CC-" : "ISC-";
    const rawId = typeof rawBody.id === "string" ? rawBody.id.trim() : "";
    const orderId = /^ISC-(?:CC-)?[A-Za-z0-9_-]{4,24}$/.test(rawId)
      ? rawId
      : `${safeOrderIdPrefix}${Date.now()}`;

    const shippingStreet = typeof rawBody.shippingStreet === "string" ? rawBody.shippingStreet.trim().slice(0, 160) : undefined;
    const shippingCity = typeof rawBody.shippingCity === "string" ? rawBody.shippingCity.trim().slice(0, 80) : undefined;
    const shippingState = typeof rawBody.shippingState === "string" ? rawBody.shippingState.trim().slice(0, 60) : undefined;
    const shippingPostalCode = typeof rawBody.shippingPostalCode === "string" ? rawBody.shippingPostalCode.trim().slice(0, 30) : undefined;
    const rawDeliveryAddress = typeof rawBody.deliveryAddress === "string" ? rawBody.deliveryAddress.trim().slice(0, 300) : "";

    const specialInstructions = typeof rawBody.specialInstructions === "string" ? rawBody.specialInstructions.trim().slice(0, 1000) : "";
    const interacRefNumber = typeof rawBody.interacRefNumber === "string" && rawBody.interacRefNumber.trim()
      ? rawBody.interacRefNumber.trim().slice(0, 80)
      : undefined;

    const eventDate = typeof rawBody.eventDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rawBody.eventDate)
      ? rawBody.eventDate
      : dateOrdered;
    const eventTime = typeof rawBody.eventTime === "string" && /^\d{2}:\d{2}$/.test(rawBody.eventTime)
      ? rawBody.eventTime
      : timeOrdered;

    if (isChinChinOnly) {
      const deliveryAddress =
        rawDeliveryAddress ||
        [shippingStreet, shippingCity, [shippingState, shippingPostalCode].filter(Boolean).join(" ")]
          .filter(Boolean)
          .join(", ");

      if (!deliveryAddress) {
        return { error: "Shipping address is required for Chin Chin orders." };
      }

      // Authoritative Chin Chin shipping rules:
      // - Free shipping for all orders $100+
      // - $10 shipping fee for orders < $100
      const shippingFee = subtotal > 0 && subtotal < 100 ? 10.0 : 0.0;
      const totalAmount = Math.round((subtotal + shippingFee) * 100) / 100;

      const locationText = [shippingCity, deliveryAddress, shippingState].filter(Boolean).join(" ");
      const isChicagoLocation = /\bchicago\b/i.test(locationText);
      const pickupAddressNote = isChicagoLocation
        ? "Shipping location is Chicago: all pickups will be local and the address will be sent when your order is confirmed."
        : undefined;

      const shippingDisplay = shippingFee === 0 ? "FREE ($0.00)" : `$${shippingFee.toFixed(2)}`;
      const billingHtml = `
      <p style="margin: 4px 0; font-size: 13px;"><b>Subtotal:</b> $${subtotal.toFixed(2)}</p>
      <p style="margin: 4px 0; font-size: 13px;"><b>Shipping Fee:</b> ${shippingDisplay}</p>
      <p style="margin: 4px 0; font-size: 14px; font-weight: bold; color: #4B2F1D;"><b>Total:</b> $${totalAmount.toFixed(2)}</p>
    `;

      return {
        order: stripUndefined({
          id: orderId,
          customerName,
          customerEmail,
          customerPhone,
          eventDate,
          eventTime,
          orderDate: eventDate,
          orderTime: eventTime,
          dateOrdered,
          timeOrdered,
          orderType: isChicagoLocation ? "pickup" : "delivery",
          deliveryAddress,
          shippingStreet,
          shippingCity,
          shippingState,
          shippingPostalCode,
          specialInstructions,
          interacRefNumber,
          paymentMethod: "interac",
          isChinChinOnly: true,
          isDepositPaid: false,
          isFullPaymentMade: false,
          paymentStatus: "PENDING PAYMENT",
          subtotal,
          shippingFee,
          totalAmount,
          amountPaid: totalAmount,
          isChicagoLocalPickup: isChicagoLocation,
          pickupAddressNote,
          backendShippingLogic: {
            isChinChinOnly: true,
            subtotal,
            shippingFee,
            freeShippingQualified: subtotal >= 100,
            isChicagoLocation,
            fulfillmentMode: isChicagoLocation ? "local_pickup" : "shipping",
            ...(pickupAddressNote ? { pickupAddressNote } : {})
          },
          verifiedCartItems: verifiedItems.map(({ id, name, unit, price, quantity, lineTotal }) => ({
            id,
            name,
            unit,
            price,
            quantity,
            lineTotal
          })),
          itemsText,
          categories,
          quantities,
          items: itemsList,
          billingHtml,
          syncStatus: "pending",
          createdAt: Date.now()
        })
      };
    }

    // Standard Catering Order validation
    const orderType = rawBody.orderType;
    if (orderType !== "delivery" && orderType !== "pickup") {
      return { error: "Invalid fulfillment method. Must be 'delivery' or 'pickup'." };
    }
    if (orderType === "delivery" && !rawDeliveryAddress) {
      return { error: "Delivery address is required for delivery orders." };
    }

    const deliveryFee = orderType === "delivery" ? 25.0 : 0.0;
    const totalAmount = Math.round((subtotal + deliveryFee) * 100) / 100;
    const totalPaid = 0.0;
    const remainingBalance = totalAmount;

    const billingHtml = `
      <p style="margin: 4px 0; font-size: 13px;"><b>Subtotal:</b> $${subtotal.toFixed(2)} CAD</p>
      ${orderType === "delivery" ? `<p style="margin: 4px 0; font-size: 13px;"><b>Delivery Fee:</b> $25.00 CAD</p>` : ""}
      <p style="margin: 4px 0; font-size: 14px; font-weight: bold; color: #4B2F1D;"><b>Total:</b> $${totalAmount.toFixed(2)} CAD</p>
      <p style="margin: 4px 0; font-size: 13px; color: #065f46;"><b>Amount Paid:</b> $${totalPaid.toFixed(2)} CAD</p>
      <p style="margin: 4px 0; font-size: 13px; color: #991b1b;"><b>Remaining Balance:</b> $${remainingBalance.toFixed(2)} CAD</p>
    `;

    return {
      order: stripUndefined({
        id: orderId,
        customerName,
        customerEmail,
        customerPhone,
        eventDate,
        eventTime,
        orderDate: eventDate,
        orderTime: eventTime,
        dateOrdered,
        timeOrdered,
        orderType,
        deliveryAddress: orderType === "delivery" ? rawDeliveryAddress : undefined,
        specialInstructions,
        interacRefNumber,
        paymentMethod: interacRefNumber || rawBody.paymentMethod === "interac" ? "interac" : null,
        isChinChinOnly: false,
        isDepositPaid: false,
        isFullPaymentMade: false,
        paymentStatus: "PENDING PAYMENT",
        subtotal,
        deliveryFee,
        totalAmount,
        amountPaid: totalPaid,
        verifiedCartItems: verifiedItems.map(({ id, name, unit, price, quantity, lineTotal }) => ({
          id,
          name,
          unit,
          price,
          quantity,
          lineTotal
        })),
        itemsText,
        categories,
        quantities,
        items: itemsList,
        billingHtml,
        syncStatus: "pending",
        createdAt: Date.now()
      })
    };
  }

  // API Route: Processes incoming order submissions from customers
  app.post("/api/submit-order", async (req, res) => {
    try {
      const { error: validationError, order: newOrder } = validateAndBuildServerOrder(req.body);
      if (validationError || !newOrder) {
        return res.status(400).json({ error: validationError || "Invalid order data." });
      }
      const orderId = newOrder.id;

      // Push to in-memory orders
      memOrders.unshift(newOrder);

      // 1. Log order to database first so customer records are never lost
      try {
        const orderDocRef = doc(db, "orders", orderId);
        await runFirestoreOp(() => setDoc(orderDocRef, newOrder), 1500, true);
      } catch (dbErr) {
        // Firestore unprovisioned/offline fallback handled by memOrders
      }

      // 2. Fetch active Google access token
      const tokenInfo = await getGoogleToken();
      if (!tokenInfo) {
        // Fallback: order is saved for manual sync
        const memIdx = memOrders.findIndex(o => o.id === orderId);
        if (memIdx !== -1) {
          memOrders[memIdx].syncStatus = "failed";
          memOrders[memIdx].syncError = "Google connection expired. Saved for later manual sync by owner.";
        }

        try {
          const orderDocRef = doc(db, "orders", orderId);
          await runFirestoreOp(() => updateDoc(orderDocRef, {
            syncStatus: "failed",
            syncError: "Google connection expired. Saved for later manual sync by owner."
          }), 1500, true);
        } catch (e) {}

        return res.json({
          status: "ok",
          synced: false,
          error: "Order received successfully! Google Workspace integration is temporarily offline. Owner will sync details shortly."
        });
      }

      // 3. Perform asynchronous Workspace Sync
      try {
        await syncOrderToWorkspace(tokenInfo.accessToken, newOrder, tokenInfo.spreadsheetId);

        const memIdx = memOrders.findIndex(o => o.id === orderId);
        if (memIdx !== -1) {
          memOrders[memIdx].syncStatus = "synced";
          memOrders[memIdx].syncedAt = Date.now();
          memOrders[memIdx].syncError = null;
        }

        try {
          const orderDocRef = doc(db, "orders", orderId);
          await runFirestoreOp(() => updateDoc(orderDocRef, {
            syncStatus: "synced",
            syncedAt: Date.now(),
            syncError: null
          }), 1500, true);
        } catch (e) {}

        res.json({ status: "ok", synced: true });
      } catch (syncErr: any) {
        console.error("Workspace sync failed during checkout:", syncErr);

        if (syncErr.message?.includes("401") || syncErr.status === 401) {
          memSettings.expiresAt = 0;
          try {
            const docRef = doc(db, "settings", "google_workspace");
            await runFirestoreOp(() => updateDoc(docRef, { expiresAt: 0 }), 1500, true);
          } catch (e) {}
        }

        const memIdx = memOrders.findIndex(o => o.id === orderId);
        if (memIdx !== -1) {
          memOrders[memIdx].syncStatus = "failed";
          memOrders[memIdx].syncError = syncErr.message || "Unknown Google Sync Error";
        }

        try {
          const orderDocRef = doc(db, "orders", orderId);
          await runFirestoreOp(() => updateDoc(orderDocRef, {
            syncStatus: "failed",
            syncError: syncErr.message || "Unknown Google Sync Error"
          }), 1500, true);
        } catch (e) {}

        res.json({
          status: "ok",
          synced: false,
          error: "Order logged safely, but Google Workspace sync encountered an error: " + syncErr.message
        });
      }
    } catch (error: any) {
      console.error("Order submission failed:", error);
      res.status(500).json({ error: "Failed to process order: " + error.message });
    }
  });

  // Mount Vite development server middleware OR serve static build files in production
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);
  });
}

startServer();
