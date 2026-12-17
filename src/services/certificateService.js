'use strict';

const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const config = require('../config');

// Renders a certificate PDF. The verification QR points at the public verify endpoint.
async function certificatePdf({ name, certificateNumber, issuedAt }) {
  const verifyUrl = `${config.publicBaseUrl || 'http://localhost:3000'}/api/certificates/verify/${certificateNumber}`;
  const qr = await QRCode.toBuffer(verifyUrl, { margin: 1, width: 160 });
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 50 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.fontSize(12).text('Nahda University - Faculty of Computer Science', { align: 'center' });
    doc.moveDown(1.5).fontSize(30).text('Certificate of Completion', { align: 'center' });
    doc.moveDown(1).fontSize(16).text('This certifies that', { align: 'center' });
    doc.moveDown(0.5).fontSize(24).text(name, { align: 'center' });
    doc.moveDown(0.5).fontSize(12).text(`Issued ${new Date(issuedAt).toISOString().slice(0, 10)}  |  Certificate No. ${certificateNumber}`, { align: 'center' });
    doc.image(qr, doc.page.width - 210, doc.page.height - 210, { width: 150 });
    doc.end();
  });
}

module.exports = { certificatePdf };
