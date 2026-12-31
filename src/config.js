// Public values only (see docs/ARCHITECTURE.md). Both empty: everything stays in this browser.
// Local test servers (localhost or 127.0.0.1) on any port but 8123 run without an account, so tests never touch the real library.
const { hostname, port } = globalThis.location ?? {};
const testing = (hostname === 'localhost' || hostname === '127.0.0.1') && port !== '8123';
export default testing ? { clientId: '', apiUrl: '' } : {
  clientId: '326479414003-tf7knpr1t61oup7opamsjjnibci4roog.apps.googleusercontent.com',
  apiUrl: 'https://script.google.com/macros/s/AKfycbxXPzKdqbcidwz63UC_PleyLHojJld8eey6BszmBWNRF0NSE3xvx0UuHqi6wCH4cYd7wQ/exec',
};
