// Firebase web config. These values are public by design (they identify the
// project in the browser); access is controlled by Firebase rules, not by
// keeping them secret.
import { getApp, getApps, initializeApp } from "firebase/app";

const firebaseConfig = {
  apiKey: "AIzaSyB9t1DBzAi2JJABl3qJgs7AiygEekFwyBA",
  authDomain: "site-mushaheed-me.firebaseapp.com",
  projectId: "site-mushaheed-me",
  storageBucket: "site-mushaheed-me.firebasestorage.app",
  messagingSenderId: "415102209969",
  appId: "1:415102209969:web:a24570c65fffffc2047790",
  measurementId: "G-NDQ1NQ384R",
};

// Reuse the app across hot reloads and client navigations.
export const firebaseApp = getApps().length ? getApp() : initializeApp(firebaseConfig);
