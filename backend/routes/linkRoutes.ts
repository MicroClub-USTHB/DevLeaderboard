import express from "express";
import rateLimit from "express-rate-limit";
import { callback, githubCallback, githubLogin, login, logout, me } from "../controllers/linkCtrl.js";

// Sign-in redirects reach MCID and GitHub, so keep a per-IP budget.
const limiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many requests, please try again later" },
});

/** Mounted at /auth: the MCID sign-in round trip, then the GitHub one. */
export const authRouter = express.Router();
authRouter.get("/login", limiter, login);
authRouter.get("/callback", limiter, callback);
authRouter.get("/github/login", limiter, githubLogin);
authRouter.get("/github/callback", limiter, githubCallback);
authRouter.post("/logout", logout);

/** Mounted at /link: the signed-in member's GitHub link. */
export const linkRouter = express.Router();
linkRouter.get("/me", me);
