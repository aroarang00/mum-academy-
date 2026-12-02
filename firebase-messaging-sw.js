/* 뮤엠 학부모 푸시 — 앱을 닫아 둬도 알림을 받는 일꾼 (사이트 맨 위 폴더에 있어야 함) */
importScripts('https://www.gstatic.com/firebasejs/9.23.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/9.23.0/firebase-messaging-compat.js');
firebase.initializeApp({
  apiKey: "AIzaSyAuPXFpt3yPsXgNFcy1i1_g_DeMk-JD2AQ",
  authDomain: "mum-academy-9e691.firebaseapp.com",
  databaseURL: "https://mum-academy-9e691-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "mum-academy-9e691",
  storageBucket: "mum-academy-9e691.firebasestorage.app",
  messagingSenderId: "295948899585",
  appId: "1:295948899585:web:8b08beff79994f61887700"
});
// 알림 내용(notification)이 담긴 메시지는 Firebase가 알아서 띄우고, 누르면 그 아이 학부모 화면을 연다
firebase.messaging();
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
