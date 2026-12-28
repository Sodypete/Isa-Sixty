/**
 * Isaiah Sixty Creations — Permanent Order Sync Webhook (Google Apps Script)
 * Cost: $0/month on any @gmail.com account (isaiahsixtycreations@gmail.com)
 *
 * SETUP (One-Time, ~3 minutes):
 * 1. Sign into Google as isaiahsixtycreations@gmail.com and open https://script.google.com
 * 2. Click "New project", name it "Isaiah Sixty Creations Order Webhook", and paste this entire file into Code.gs.
 * 3. Go to Project Settings (gear icon) -> Script Properties -> Add script property:
 *      Property: WEBHOOK_SECRET
 *      Value:    <paste a long random secret, e.g. 32+ characters — must match APPS_SCRIPT_WEBHOOK_SECRET on your server>
 *    (Optional) Add:
 *      Property: OWNER_EMAIL
 *      Value:    isaiahsixtycreations@gmail.com
 * 4. Click Deploy -> New deployment -> Select type: "Web app"
 *      - Execute as: Me (isaiahsixtycreations@gmail.com)
 *      - Who has access: Anyone
 *    Click Deploy, authorize Sheets / Calendar / Gmail once, and copy the Web App URL (https://script.google.com/macros/s/.../exec).
 * 5. Set APPS_SCRIPT_WEBHOOK_URL and APPS_SCRIPT_WEBHOOK_SECRET in your hosting environment (e.g. Hostinger) and restart the app.
 */

const SPREADSHEET_NAME = 'Isaiah Sixty Creations Orders';
const DEFAULT_OWNER_EMAIL = 'isaiahsixtycreations@gmail.com';

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ ok: false, error: 'Missing request body.' });
    }

    const payload = JSON.parse(e.postData.contents);
    const props = PropertiesService.getScriptProperties();
    const expectedSecret = props.getProperty('WEBHOOK_SECRET');

    if (!expectedSecret) {
      return jsonResponse({
        ok: false,
        error: 'WEBHOOK_SECRET is not set in Apps Script Project Settings -> Script Properties.'
      });
    }

    if (!payload || typeof payload.secret !== 'string' || !constantTimeEquals(payload.secret, expectedSecret)) {
      return jsonResponse({ ok: false, error: 'Unauthorized webhook secret.' });
    }

    // Connection health check (does not create orders or send emails)
    if (payload.action === 'ping') {
      const sheet = getOrCreateOrderSheet(props);
      return jsonResponse({
        ok: true,
        action: 'ping',
        account: Session.getActiveUser().getEmail() || props.getProperty('OWNER_EMAIL') || DEFAULT_OWNER_EMAIL,
        spreadsheetId: sheet.getParent().getId(),
        spreadsheetUrl: sheet.getParent().getUrl(),
        remainingDailyEmails: MailApp.getRemainingDailyQuota()
      });
    }

    const order = payload.order;
    if (!order || typeof order !== 'object' || !order.id) {
      return jsonResponse({ ok: false, error: 'Invalid order payload.' });
    }

    // Prevent concurrent race conditions on duplicate submissions
    const lock = LockService.getScriptLock();
    lock.waitLock(15000);
    try {
      const sheet = getOrCreateOrderSheet(props);
      const spreadsheetId = sheet.getParent().getId();

      // Idempotency check: skip if this order ID was already recorded
      if (isDuplicateOrder(sheet, String(order.id))) {
        return jsonResponse({
          ok: true,
          duplicate: true,
          spreadsheetId: spreadsheetId
        });
      }

      // 1. Append order (and monthly summary row when month rolls over) to Google Sheets
      appendOrderRow(sheet, order);

      // 2. Book event on primary Google Calendar
      createOrderCalendarEvent(order);

      // 3. Send Customer Receipt + Owner Notification emails via Gmail / MailApp
      const ownerEmail = props.getProperty('OWNER_EMAIL') || DEFAULT_OWNER_EMAIL;
      sendOrderNotificationEmails(order, ownerEmail);

      return jsonResponse({
        ok: true,
        spreadsheetId: spreadsheetId,
        remainingDailyEmails: MailApp.getRemainingDailyQuota()
      });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: err && err.message ? String(err.message) : String(err)
    });
  }
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function constantTimeEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  let diff = a.length ^ b.length;
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHeader(value) {
  return String(value == null ? '' : value)
    .replace(/[\r\n\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Neutralize spreadsheet formula injection on untrusted customer text cells
function sanitizeSheetCell(value) {
  const str = String(value == null ? '' : value);
  if (/^[=+\-@\t\r]/.test(str)) {
    return "'" + str;
  }
  return str;
}

function getOrCreateOrderSheet(props) {
  const cachedId = props.getProperty('SPREADSHEET_ID');
  if (cachedId) {
    try {
      const ss = SpreadsheetApp.openById(cachedId);
      return ensureHeaderRow(ss.getSheets()[0]);
    } catch (e) {
      // Cached spreadsheet deleted or inaccessible; search Drive or recreate
    }
  }

  const files = DriveApp.getFilesByName(SPREADSHEET_NAME);
  while (files.hasNext()) {
    const file = files.next();
    if (!file.isTrashed() && file.getMimeType() === MimeType.GOOGLE_SHEETS) {
      props.setProperty('SPREADSHEET_ID', file.getId());
      const ss = SpreadsheetApp.openById(file.getId());
      return ensureHeaderRow(ss.getSheets()[0]);
    }
  }

  const newSs = SpreadsheetApp.create(SPREADSHEET_NAME);
  props.setProperty('SPREADSHEET_ID', newSs.getId());
  return ensureHeaderRow(newSs.getSheets()[0]);
}

function ensureHeaderRow(sheet) {
  if (sheet.getLastRow() === 0) {
    sheet.appendRow([
      'Order Number',
      'Category',
      'Amount Ordered',
      'Item Ordered',
      'Amount Paid',
      'Payment Status',
      'Date Ordered',
      'Time Ordered',
      'Order Date',
      'Order Time'
    ]);
    sheet.getRange(1, 1, 1, 10).setFontWeight('bold');
  }
  return sheet;
}

function isDuplicateOrder(sheet, orderId) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return false;
  const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (let i = ids.length - 1; i >= 0; i--) {
    if (String(ids[i][0]).trim() === orderId.trim()) {
      return true;
    }
  }
  return false;
}

function appendOrderRow(sheet, order) {
  const dateOrdered = String(order.dateOrdered || Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'));
  const lastRow = sheet.getLastRow();

  // Check for monthly transition and insert Monthly Summary row when month changes
  if (lastRow >= 2) {
    const rows = sheet.getRange(2, 1, lastRow - 1, 10).getValues();
    let lastOrderIdx = -1;
    for (let i = rows.length - 1; i >= 0; i--) {
      if (!String(rows[i][0]).startsWith('SUMMARY')) {
        lastOrderIdx = i;
        break;
      }
    }

    if (lastOrderIdx !== -1 && rows[lastOrderIdx][6]) {
      const lastDate = new Date(rows[lastOrderIdx][6]);
      const newDate = new Date(dateOrdered);
      if (!isNaN(lastDate.getTime()) && !isNaN(newDate.getTime())) {
        const lastMonthYear = lastDate.getFullYear() + '-' + String(lastDate.getMonth() + 1).padStart(2, '0');
        const newMonthYear = newDate.getFullYear() + '-' + String(newDate.getMonth() + 1).padStart(2, '0');

        if (lastMonthYear !== newMonthYear) {
          let startRow = -1;
          let endRow = -1;
          const itemCounts = {};

          for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            if (String(row[0]).startsWith('SUMMARY')) continue;
            if (!row[6]) continue;
            const rDate = new Date(row[6]);
            if (isNaN(rDate.getTime())) continue;
            const rMonthYear = rDate.getFullYear() + '-' + String(rDate.getMonth() + 1).padStart(2, '0');
            if (rMonthYear === lastMonthYear) {
              if (startRow === -1) startRow = i + 2;
              endRow = i + 2;
              const itemsArr = String(row[3] || '').split(',').map(function(s) { return s.trim(); });
              const qtysArr = String(row[2] || '').split(',').map(function(s) { return parseInt(s.trim(), 10) || 1; });
              for (let k = 0; k < itemsArr.length; k++) {
                if (!itemsArr[k]) continue;
                itemCounts[itemsArr[k]] = (itemCounts[itemsArr[k]] || 0) + (qtysArr[k] || 1);
              }
            }
          }

          if (startRow !== -1 && endRow !== -1) {
            let mostOrderedItem = 'None';
            let maxQty = 0;
            Object.keys(itemCounts).forEach(function(itemName) {
              if (itemCounts[itemName] > maxQty) {
                maxQty = itemCounts[itemName];
                mostOrderedItem = itemName;
              }
            });

            const monthLabel = Utilities.formatDate(lastDate, Session.getScriptTimeZone(), 'MMMM yyyy');
            const summaryDateStr = Utilities.formatDate(lastDate, Session.getScriptTimeZone(), 'yyyy-MM-dd');
            sheet.appendRow([
              'SUMMARY - ' + monthLabel,
              'Monthly Summary',
              maxQty + ' units',
              'Most Ordered: ' + sanitizeSheetCell(mostOrderedItem),
              '=SUM(E' + startRow + ':E' + endRow + ')',
              'SUMMARY COMPLETE',
              summaryDateStr,
              '23:59',
              '',
              ''
            ]);
          }
        }
      }
    }
  }

  sheet.appendRow([
    sanitizeSheetCell(order.id),
    sanitizeSheetCell(order.categories || ''),
    sanitizeSheetCell(order.quantities || ''),
    sanitizeSheetCell(order.items || ''),
    Number(order.amountPaid) || 0,
    sanitizeSheetCell(order.paymentStatus || 'PENDING PAYMENT'),
    sanitizeSheetCell(dateOrdered),
    sanitizeSheetCell(order.timeOrdered || ''),
    sanitizeSheetCell(order.orderDate || order.eventDate || ''),
    sanitizeSheetCell(order.orderTime || order.eventTime || '')
  ]);
}

function createOrderCalendarEvent(order) {
  const calendar = CalendarApp.getDefaultCalendar();
  const dateStr = String(order.orderDate || order.eventDate || Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'));
  const timeStr = String(order.orderTime || order.eventTime || '12:00');
  const dateParts = dateStr.split('-').map(Number);
  const timeParts = timeStr.split(':').map(Number);

  const startTime = new Date(
    dateParts[0] || new Date().getFullYear(),
    (dateParts[1] || 1) - 1,
    dateParts[2] || 1,
    timeParts[0] || 12,
    timeParts[1] || 0,
    0
  );
  const endTime = new Date(startTime.getTime() + 60 * 60 * 1000);

  const descriptionLines = [
    'Order Reference: ' + order.id,
    'Customer: ' + (order.customerName || '') + ' (' + (order.customerPhone || '') + ')',
    'Fulfillment: ' + String(order.orderType || 'pickup').toUpperCase(),
    order.isChicagoLocalPickup
      ? 'Chicago Local Pickup: ' + (order.pickupAddressNote || 'Local pickup — send address upon order confirmation.')
      : '',
    order.deliveryAddress ? 'Address: ' + order.deliveryAddress : '',
    order.interacRefNumber ? 'Interac Ref Number: ' + order.interacRefNumber : '',
    'Items Ordered: ' + (order.items || ''),
    order.specialInstructions ? 'Special Instructions: ' + order.specialInstructions : ''
  ].filter(Boolean).join('\n');

  calendar.createEvent(
    'Order ' + order.id + ' - ' + (order.customerName || 'Customer'),
    startTime,
    endTime,
    {
      description: descriptionLines,
      location: order.deliveryAddress || 'Kitchen Pickup'
    }
  );
}

function buildBillingSummaryHtml(order) {
  const isChinChin = !!order.isChinChinOnly;
  const currency = isChinChin ? '' : ' CAD';
  const subtotal = Number(order.subtotal || 0);
  const totalAmount = Number(order.totalAmount || order.amountPaid || 0);
  const amountPaid = Number(order.amountPaid || 0);
  const lines = [
    '<p style="margin: 4px 0; font-size: 13px;"><b>Subtotal:</b> $' + subtotal.toFixed(2) + currency + '</p>'
  ];

  if (isChinChin) {
    const shippingFee = Number(order.shippingFee || 0);
    const shippingText = shippingFee === 0 ? 'FREE ($0.00)' : '$' + shippingFee.toFixed(2);
    lines.push('<p style="margin: 4px 0; font-size: 13px;"><b>Shipping Fee:</b> ' + shippingText + '</p>');
    lines.push('<p style="margin: 4px 0; font-size: 14px; font-weight: bold; color: #4B2F1D;"><b>Total:</b> $' + totalAmount.toFixed(2) + '</p>');
  } else {
    const deliveryFee = Number(order.deliveryFee || 0);
    if (order.orderType === 'delivery' || deliveryFee > 0) {
      lines.push('<p style="margin: 4px 0; font-size: 13px;"><b>Delivery Fee:</b> $' + deliveryFee.toFixed(2) + ' CAD</p>');
    }
    const remaining = Math.max(0, totalAmount - amountPaid);
    lines.push('<p style="margin: 4px 0; font-size: 14px; font-weight: bold; color: #4B2F1D;"><b>Total:</b> $' + totalAmount.toFixed(2) + ' CAD</p>');
    lines.push('<p style="margin: 4px 0; font-size: 13px; color: #065f46;"><b>Amount Paid:</b> $' + amountPaid.toFixed(2) + ' CAD</p>');
    lines.push('<p style="margin: 4px 0; font-size: 13px; color: #991b1b;"><b>Remaining Balance:</b> $' + remaining.toFixed(2) + ' CAD</p>');
  }

  return lines.join('\n');
}

function sendOrderNotificationEmails(order, ownerEmail) {
  const safeId = escapeHtml(order.id);
  const safeName = escapeHtml(order.customerName);
  const safeEmail = escapeHtml(order.customerEmail);
  const safePhone = escapeHtml(order.customerPhone);
  const safeOrderType = escapeHtml(String(order.orderType || 'pickup').toUpperCase());
  const safeEventDate = escapeHtml(order.eventDate || order.orderDate || '');
  const safeEventTime = escapeHtml(order.eventTime || order.orderTime || '');
  const safeItemsText = escapeHtml(order.itemsText || order.items || '');
  const safePaymentStatus = escapeHtml(order.paymentStatus || 'PENDING PAYMENT');
  const deliveryAddressHtml = order.deliveryAddress
    ? '<p style="margin: 4px 0; font-size: 13px;"><b>Delivery / Shipping Address:</b> ' + escapeHtml(order.deliveryAddress) + '</p>'
    : '';
  const interacRefHtml = order.interacRefNumber
    ? '<p style="margin: 4px 0; font-size: 13px;"><b>Interac Ref Number:</b> ' + escapeHtml(order.interacRefNumber) + '</p>'
    : '';
  const billingHtml = buildBillingSummaryHtml(order);

  // 1. Customer Receipt Email
  const cleanOrderId = sanitizeHeader(order.id);
  const cleanCustomerName = sanitizeHeader(order.customerName || 'Customer');
  const cleanCustomerEmail = sanitizeHeader(order.customerEmail || '');
  const hasValidCustomerEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanCustomerEmail);
  const customerSubject = 'Order Receipt - Isaiah Sixty Creations [' + cleanOrderId + ']';
  const customerHtml =
    '<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #eaeaea; border-radius: 12px; color: #333;">' +
      '<h2 style="color: #8B5E34; border-bottom: 2px solid #8B5E34; padding-bottom: 10px; margin-top: 0;">Isaiah Sixty Creations</h2>' +
      '<p style="font-size: 14px; line-height: 1.5;">Dear ' + safeName + ',</p>' +
      '<p style="font-size: 14px; line-height: 1.5;">Your order has been received and logged to our system. Details below:</p>' +
      '<div style="background-color: #fdfbf7; border: 1px solid #f5efeb; padding: 15px; border-radius: 8px; margin: 15px 0;">' +
        '<h3 style="margin-top: 0; color: #4B2F1D; font-size: 15px;">Order Summary [' + safeId + ']</h3>' +
        '<p style="margin: 4px 0; font-size: 13px;"><b>Customer Name:</b> ' + safeName + '</p>' +
        '<p style="margin: 4px 0; font-size: 13px;"><b>Contact Phone:</b> ' + safePhone + '</p>' +
        '<p style="margin: 4px 0; font-size: 13px;"><b>Fulfillment:</b> ' + safeOrderType + '</p>' +
        '<p style="margin: 4px 0; font-size: 13px;"><b>Date &amp; Time:</b> ' + safeEventDate + ' @ ' + safeEventTime + '</p>' +
        deliveryAddressHtml +
        interacRefHtml +
        '<h4 style="border-top: 1px dashed #eaeaea; padding-top: 10px; margin-bottom: 8px; color: #4B2F1D; font-size: 13px;">Ordered Items:</h4>' +
        '<pre style="font-family: monospace; font-size: 12px; white-space: pre-wrap; background: #fff; padding: 10px; border-radius: 4px; border: 1px solid #eaeaea; margin: 0;">' + safeItemsText + '</pre>' +
        '<div style="border-top: 1px dashed #eaeaea; padding-top: 10px; margin-top: 15px;">' +
          billingHtml +
          '<p style="margin: 8px 0 0 0; font-size: 13px; color: #065f46; font-weight: bold;">Payment Status: ' + safePaymentStatus + '</p>' +
        '</div>' +
      '</div>' +
      '<div style="background-color: #fdfbf7; border: 1px solid #e5e7eb; padding: 12px 15px; border-radius: 8px; margin: 15px 0; font-size: 12px; color: #4b5563;">' +
        '<p style="margin: 0 0 6px 0; font-weight: bold; color: #1f2937;">Isaiah Sixty Creations Ordering Notice:</p>' +
        '<ul style="margin: 0; padding-left: 18px; line-height: 1.5; color: #6b7280;">' +
          '<li>We require a minimum 48-hour advanced booking for large tray sizes.</li>' +
          '<li>Estimated items (*) like swallow rolls and plain rice trays are custom adjustable to cater to custom crowd guest count requests.</li>' +
          '<li>Please explicitly state allergies or spices customization requests inside the Special Instructions chef box.</li>' +
        '</ul>' +
      '</div>' +
      '<p style="font-size: 14px; line-height: 1.5; margin-top: 20px;">Have a delicious day,<br><b>Isaiah Sixty Creations</b></p>' +
    '</div>';

  if (hasValidCustomerEmail) {
    MailApp.sendEmail({
      to: cleanCustomerEmail,
      subject: customerSubject,
      htmlBody: customerHtml,
      name: 'Isaiah Sixty Creations'
    });
  }

  // 2. Owner Notification Email
  const ownerSubject = '[New Order] ' + cleanOrderId + ' - ' + cleanCustomerName;
  const chicagoHtml = order.isChicagoLocalPickup
    ? '<p style="color: #92400e; background-color: #fef3c7; border: 1px solid #f59e0b; padding: 10px 12px; border-radius: 6px; font-size: 13px; margin: 10px 0;"><b>BACKEND SHIPPING LOGIC (CHICAGO LOCAL PICKUP):</b> ' +
      escapeHtml(order.pickupAddressNote || 'Shipping location is Chicago — all pickups are local and the address will be sent when the order is confirmed.') +
      '</p>'
    : '';
  const instructionsHtml = order.specialInstructions
    ? '<p style="color: #991b1b; background-color: #fef2f2; border: 1px solid #fca5a5; padding: 12px; border-radius: 6px; font-size: 14px;"><b>SPECIAL INSTRUCTIONS: ' + escapeHtml(String(order.specialInstructions).toUpperCase()) + '</b></p>'
    : '<p style="color: #6b7280; font-size: 13px;">No special instructions specified.</p>';

  const ownerHtml =
    '<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #eaeaea; color: #333;">' +
      '<h2 style="color: #1F2937; border-bottom: 2px solid #8B5E34; padding-bottom: 10px; margin-top: 0;">New Order Booking Received!</h2>' +
      chicagoHtml +
      '<div style="background-color: #f9fafb; border: 1px solid #e5e7eb; padding: 15px; border-radius: 8px; margin: 15px 0;">' +
        '<p style="margin: 4px 0; font-size: 13px;"><b>Order ID:</b> ' + safeId + '</p>' +
        '<p style="margin: 4px 0; font-size: 13px;"><b>Customer Name:</b> ' + safeName + '</p>' +
        '<p style="margin: 4px 0; font-size: 13px;"><b>Customer Email:</b> ' + safeEmail + '</p>' +
        '<p style="margin: 4px 0; font-size: 13px;"><b>Customer Phone:</b> ' + safePhone + '</p>' +
        '<p style="margin: 4px 0; font-size: 13px;"><b>Fulfillment:</b> ' + safeOrderType + '</p>' +
        '<p style="margin: 4px 0; font-size: 13px;"><b>Order Date &amp; Time:</b> <b>' + safeEventDate + ' @ ' + safeEventTime + '</b></p>' +
        deliveryAddressHtml +
        interacRefHtml +
        '<h4 style="border-top: 1px dashed #e5e7eb; padding-top: 10px; margin-bottom: 8px;">Ordered Items:</h4>' +
        '<pre style="font-family: monospace; font-size: 12px; white-space: pre-wrap; background: #fff; padding: 10px; border: 1px solid #e5e7eb; margin: 0;">' + safeItemsText + '</pre>' +
        '<div style="border-top: 1px dashed #e5e7eb; padding-top: 10px; margin-top: 15px;">' +
          billingHtml +
          '<p style="margin: 8px 0 0 0; font-size: 13px; color: #065f46; font-weight: bold;">Payment Status: ' + safePaymentStatus + '</p>' +
        '</div>' +
      '</div>' +
      '<h3 style="color: #1F2937; font-size: 14px; margin-top: 20px;">Chef &amp; Dietary Customizations:</h3>' +
      instructionsHtml +
      '<p style="font-size: 12px; color: #6b7280; border-top: 1px solid #e5e7eb; padding-top: 10px; margin-top: 25px;">Synced automatically via Isaiah Sixty Creations Permanent Apps Script Webhook.</p>' +
    '</div>';

  MailApp.sendEmail({
    to: ownerEmail,
    replyTo: hasValidCustomerEmail ? cleanCustomerEmail : ownerEmail,
    subject: ownerSubject,
    htmlBody: ownerHtml,
    name: 'Isaiah Sixty Creations Orders'
  });
}
