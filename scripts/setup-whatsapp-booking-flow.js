#!/usr/bin/env node
/**
 * One-command script to register your Flow public key, create/update the live
 * Dissafyt Booking Calendar Flow (data_api_version 3.0), upload booking-flow.json,
 * and publish it on Meta WhatsApp Cloud API (v23.0).
 *
 * Usage:
 *   node scripts/setup-whatsapp-booking-flow.js <WABA_ID> <PHONE_NUMBER_ID> <ACCESS_TOKEN> [EXISTING_FLOW_ID]
 */

const fs = require('fs');
const path = require('path');

const wabaId = process.argv[2] || process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || process.env.WHATSAPP_WABA_ID;
const phoneNumberId = process.argv[3] || process.env.WHATSAPP_PHONE_NUMBER_ID;
const accessToken = process.argv[4] || process.env.WHATSAPP_ACCESS_TOKEN;
const existingFlowId = process.argv[5] || '';
const endpointUri = 'https://www.dissafyt.com/api/whatsapp/flow-endpoint';
const apiVersion = 'v23.0';

if (!wabaId || !phoneNumberId || !accessToken) {
  console.error('\nUsage:');
  console.error('  node scripts/setup-whatsapp-booking-flow.js <WABA_ID> <PHONE_NUMBER_ID> <ACCESS_TOKEN> [EXISTING_FLOW_ID]\n');
  process.exit(1);
}

const publicKeyPath = path.join(__dirname, '..', 'packages', 'api', 'src', 'whatsapp', 'keys', 'flow_public_key.pem');
const flowJsonPath = path.join(__dirname, '..', 'packages', 'api', 'src', 'whatsapp', 'booking-flow.json');

async function main() {
  if (!fs.existsSync(publicKeyPath)) {
    throw new Error(`Public key missing: ${publicKeyPath}`);
  }
  if (!fs.existsSync(flowJsonPath)) {
    throw new Error(`Flow JSON missing: ${flowJsonPath}`);
  }

  const publicKey = fs.readFileSync(publicKeyPath, 'utf8').trim();
  const flowJsonContent = fs.readFileSync(flowJsonPath, 'utf8');

  // 1. Register RSA public key for Flow encryption
  console.log('\n1) Uploading Flow RSA public key to Meta...');
  const keyParams = new URLSearchParams();
  keyParams.append('business_public_key', publicKey);

  const keyRes = await fetch(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/whatsapp_business_encryption`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: keyParams.toString(),
  });
  const keyData = await keyRes.json();
  if (!keyRes.ok || !keyData.success) {
    console.error('Public key upload failed:', JSON.stringify(keyData, null, 2));
    process.exit(1);
  }
  console.log('   OK: Public key registered.');

  // 2. Create a new Flow (or reuse existing Flow ID)
  let flowId = existingFlowId;
  if (!flowId) {
    console.log('\n2) Creating "Dissafyt Express Booking" Flow...');
    const createRes = await fetch(`https://graph.facebook.com/${apiVersion}/${wabaId}/flows`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: `Dissafyt Express Booking ${Date.now()}`,
        categories: ['APPOINTMENT_BOOKING'],
        endpoint_uri: endpointUri,
      }),
    });
    const createData = await createRes.json();
    if (!createRes.ok || !createData.id) {
      console.error('Flow creation failed:', JSON.stringify(createData, null, 2));
      process.exit(1);
    }
    flowId = createData.id;
    console.log(`   OK: Created Flow ID = ${flowId}`);
  } else {
    console.log(`\n2) Updating endpoint URI on existing Flow ${flowId}...`);
    const updRes = await fetch(`https://graph.facebook.com/${apiVersion}/${flowId}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ endpoint_uri: endpointUri }),
    });
    const updData = await updRes.json();
    if (!updRes.ok) {
      console.warn('   Warning updating endpoint_uri (continuing):', JSON.stringify(updData));
    }
  }

  // 3. Upload booking-flow.json asset
  console.log('\n3) Uploading booking-flow.json...');
  const form = new FormData();
  form.append('name', 'flow.json');
  form.append('asset_type', 'FLOW_JSON');
  form.append('file', new Blob([flowJsonContent], { type: 'application/json' }), 'flow.json');

  const assetRes = await fetch(`https://graph.facebook.com/${apiVersion}/${flowId}/assets`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
    body: form,
  });
  const assetData = await assetRes.json();
  if (!assetRes.ok || (Array.isArray(assetData.validation_errors) && assetData.validation_errors.length > 0)) {
    console.error('Flow JSON validation failed:', JSON.stringify(assetData, null, 2));
    process.exit(1);
  }
  console.log('   OK: flow.json uploaded with zero validation errors.');

  // 4. Publish the Flow
  console.log('\n4) Publishing Flow...');
  const pubRes = await fetch(`https://graph.facebook.com/${apiVersion}/${flowId}/publish`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
  const pubData = await pubRes.json();
  if (!pubRes.ok || !pubData.success) {
    console.error('Flow publish failed:', JSON.stringify(pubData, null, 2));
    console.error(`\nDraft Flow ID ${flowId} is ready — inspect it in WhatsApp Manager -> Account tools -> Flows.`);
    process.exit(1);
  }

  console.log('\nSUCCESS! Your live WhatsApp Booking Calendar Flow is published.');
  console.log(`\nNext step: Set this environment variable in Vercel and Redeploy:`);
  console.log(`  WHATSAPP_FLOW_ID=${flowId}\n`);
}

main().catch((err) => {
  console.error('\nSetup failed:', err.message);
  process.exit(1);
});
