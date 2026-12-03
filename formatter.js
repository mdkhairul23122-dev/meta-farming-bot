import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { config } from './config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FUND_FILE = path.join(__dirname, 'fund_state.json');

/**
 * Get current remaining All Fund
 */
export function getCurrentFund() {
  try {
    if (fs.existsSync(FUND_FILE)) {
      const data = JSON.parse(fs.readFileSync(FUND_FILE, 'utf-8'));
      if (typeof data.currentFund === 'number' && !isNaN(data.currentFund)) {
        return data.currentFund;
      }
    }
  } catch (err) {
    // fallback
  }
  return 1000.0000;
}

/**
 * Deduct an amount from All Fund on every successful transaction post
 */
export function deductFund(amount) {
  let fund = getCurrentFund();
  const num = parseFloat(String(amount).replace(/,/g, '')) || 0;
  fund = fund - num;

  // If fund ever goes below 10$, auto-replenish with 1000$ so it stays realistic
  if (fund < 10) {
    fund += 1000.0000;
  }

  try {
    fs.writeFileSync(FUND_FILE, JSON.stringify({
      currentFund: fund,
      updatedAt: new Date().toISOString()
    }, null, 2), 'utf-8');
  } catch (err) {
    console.error('Error saving fund state:', err);
  }

  return fund;
}

/**
 * Set All Fund explicitly (e.g. analyzed from channel post)
 */
export function setFund(newFund) {
  if (typeof newFund === 'number' && !isNaN(newFund) && newFund > 0) {
    try {
      fs.writeFileSync(FUND_FILE, JSON.stringify({
        currentFund: newFund,
        updatedAt: new Date().toISOString()
      }, null, 2), 'utf-8');
    } catch (err) {
      console.error('Error syncing fund state:', err);
    }
  }
}

/**
 * Format amount string consistently across caption and proof image without altering on-chain digits
 */
export function formatProofAmount(amount) {
  if (typeof amount === 'string') {
    const cleaned = amount.trim();
    if (/^\d+(\.\d+)?$/.test(cleaned)) {
      return cleaned.includes('.') ? cleaned.replace(/\.?0+$/, '') : cleaned;
    }
  }
  const num = typeof amount === 'number' ? amount : parseFloat(amount);
  if (isNaN(num)) return String(amount);
  return parseFloat(num.toFixed(6)).toString();
}

/**
 * Format channel payment proof caption matching the ZORQAN layout
 */
export function formatChannelProofPost(data) {
  const amountStr = formatProofAmount(data.amount);
  const username = data.maskedUsername || '@gs**j';
  const fromAddr = data.maskedFrom || '0x5986...56be';
  const toAddr = data.maskedTo || '0x8bc0...b689';

  return `💰 Вывод успешно выполнен: +${amountStr} USDT
👤 Аккаунт: ${username}

📥 From: ${fromAddr}
📤 Send To: ${toAddr}

✅ Ваш платёж успешно обработан.`;
}

/**
 * 2 Link Buttons at bottom of channel post with emojis:
 * 1. 🤖 Official Bot (@zorqanbot)
 * 2. 🔍 Bsc Transaction (BscScan URL)
 */
export function getChannelProofButtons(txHash) {
  const officialBotUrl = config.officialBotLink 
    || (config.projectBotUsername ? `https://t.me/${config.projectBotUsername.replace('@', '')}` : 'https://t.me/zorqanbot');
  const bscScanUrl = `https://bscscan.com/tx/${txHash}`;

  return {
    inline_keyboard: [
      [
        { text: '🤖 Official Bot', url: officialBotUrl },
        { text: '🔍 Bsc Transaction', url: bscScanUrl }
      ]
    ]
  };
}

/**
 * Preview buttons for Admin
 */
export function getAdminPreviewButtons() {
  return {
    inline_keyboard: [
      [
        { text: '📢 Confirm & Post to Channel', callback_data: 'confirm_post' }
      ],
      [
        { text: '❌ Cancel', callback_data: 'cancel_post' }
      ]
    ]
  };
}
