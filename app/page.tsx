"use client";

import React, { useEffect, useRef, useState } from "react";
import Layout from "./components/Layout";
import SearchBar from "./components/SearchBar";
import ProfileCard from "./components/ProfileCard";
import ProfileAIAnalysis from "./components/ProfileAIAnalysis";
import SampleReport from "./components/SampleReport";
import ShareModal from "./components/ShareModal";
import { StatsGrid } from "./components/StatsGrid";
import { Card, CardContent } from "./components/Card";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Sparkles, Share2, RotateCcw, ScanSearch } from "lucide-react";
import { useSessionAuth } from "@/app/lib/use-session-auth";
import { errorMessage } from "@/app/lib/errors";

type Analysis = React.ComponentProps<typeof ProfileAIAnalysis>["analysis"];
type GitHubData = {
  profile: React.ComponentProps<typeof ProfileCard>["profile"];
  repos: unknown[];
  pullRequests: { open: number; merged: number };
  recentActivity: { commits: number; activeRepositories: number };
  analysis?: Analysis;
  fetchedWithAuth?: boolean;
  /** Account that loaded this data, null for a guest. */
  viewerId?: string | null;
};

export default function HomePage() {
  const router = useRouter();
  const { isSignedIn, isLoaded, user } = useSessionAuth();
  const started = useRef(false);
  /** Number of the newest search. An older answer that arrives late is ignored. */
  const search = useRef(0);

  const [data, setData] = useState<GitHubData | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | { error: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);

  /* ===============================
     🔥 CORE FETCH (AUTH AWARE)
  =============================== */
  const fetchGithubData = async (username: string, includePrivate = false) => {
    const current = ++search.current;
    setLoading(true);
    setError(null);
    setAnalysis(null);

    try {
      const res = await fetch("/api/github", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username,
          accessToken: includePrivate ? "session" : null,
        }),
      });

      const result = await res.json();
      if (current !== search.current) return;
      if (!res.ok) throw new Error(result.error);

      const payload = {
        ...result,
        fetchedWithAuth: includePrivate,
        viewerId: user?.userId ?? null,
      };

      setData(payload);
      localStorage.setItem("githubData", JSON.stringify(payload));
      window.dispatchEvent(new Event("github-profile-updated"));

      fetchProfileAnalysis(payload);
    } catch (err: unknown) {
      if (current !== search.current) return;
      setError(errorMessage(err, "User not found or GitHub API error"));
      setData(null);
    } finally {
      if (current === search.current) setLoading(false);
    }
  };

  /* ===============================
     🤖 AI ANALYSIS
  =============================== */
  const fetchProfileAnalysis = async (githubData: GitHubData) => {
    const current = search.current;
    setAiLoading(true);
    try {
      const res = await fetch("/api/profile-analysis", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profile: githubData.profile,
          repos: githubData.repos,
          pullRequests: githubData.pullRequests,
          recentActivity: githubData.recentActivity,
        }),
      });

      const result = await res.json();
      if (current !== search.current) return;
      if (!res.ok || !result.analysis) throw new Error(result.error || "AI analysis failed");
      const updated = { ...githubData, analysis: result.analysis };

      setAnalysis(result.analysis);
      setData(updated);
      localStorage.setItem("githubData", JSON.stringify(updated));
    } catch (err: unknown) {
      if (current === search.current) setAnalysis({ error: errorMessage(err, "AI analysis failed") });
    } finally {
      if (current === search.current) setAiLoading(false);
    }
  };

  /* ===============================
     📦 FIRST LOAD: CACHE OR URL PARAM
  =============================== */
  useEffect(() => {
    // Wait for the sign-in state, so a profile is loaded and analyzed only once.
    if (!isLoaded || started.current) return;
    started.current = true;

    let cached = null;
    try {
      cached = JSON.parse(localStorage.getItem("githubData") || "null");
    } catch {
      localStorage.removeItem("githubData");
    }
    if (!cached?.profile?.username || !cached.pullRequests || !cached.recentActivity) cached = null;
    // Saved by another account in this browser. Data a guest loaded is public and may stay.
    if (cached?.fetchedWithAuth && cached.viewerId !== user?.userId) {
      localStorage.removeItem("githubData");
      cached = null;
    }

    const requested = new URLSearchParams(window.location.search).get("user") || cached?.profile.username;
    if (!requested) return;

    const isCached = cached?.profile.username.toLowerCase() === requested.toLowerCase();
    if (isCached && cached.analysis && (cached.fetchedWithAuth || !isSignedIn)) {
      setData(cached);
      setAnalysis(cached.analysis);
      router.push(`?user=${encodeURIComponent(cached.profile.username)}`, { scroll: false });
    } else {
      fetchGithubData(requested, isSignedIn);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, when the sign-in state is known
  }, [isLoaded, isSignedIn]);

  /* ===============================
     🔎 SEARCH
  =============================== */
  const handleSearch = (username: string) => {
    router.push(`?user=${encodeURIComponent(username)}`, { scroll: false });
    fetchGithubData(username, isSignedIn);
  };

  const handleReset = () => {
    search.current++;
    setAiLoading(false);
    localStorage.removeItem("githubData");
    setData(null);
    setAnalysis(null);
    router.push("/", { scroll: false });
  };

  /* ===============================
     ⏳ LOADING
  =============================== */
  if (loading) {
    return (
      <Layout>
        <div className="flex items-center justify-center min-h-[60vh]">
          <div className="w-12 h-12 border-4 border-emerald-200 border-t-emerald-600 rounded-full animate-spin" />
        </div>
      </Layout>
    );
  }

  return (
    <Layout>
      {/* ================= HERO ================= */}
      {!data && (
        <div className="max-w-4xl mx-auto px-4 py-20 text-center">
          <div className="flex justify-center mb-6">
            <div className="p-3 bg-emerald-600 rounded-2xl">
              <Sparkles className="w-8 h-8 text-white" />
            </div>
          </div>

          <h1 className="text-4xl sm:text-5xl font-bold mb-4 text-gray-900 dark:text-white">See what changed. Fix one issue at a time.</h1>

          <p className="text-gray-600 dark:text-gray-300 mb-8 text-lg">
            Review the evidence and the exact diff before anything touches GitHub.
          </p>

          <div className="flex flex-wrap justify-center gap-3">
          <Link href="/demo" className="inline-flex items-center px-6 py-3 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold rounded-lg transition-colors">Try a sample review</Link>
          {isSignedIn ? (
            <Link href="/repos" className="inline-flex items-center gap-2 px-6 py-3 border border-gray-300 dark:border-gray-600 text-gray-900 dark:text-white hover:bg-gray-100 dark:hover:bg-gray-800 font-semibold rounded-lg transition-colors">
              <ScanSearch className="w-5 h-5" /> Scan my repository
            </Link>
          ) : (
            <a href="/api/auth/github/start?next=/repos" className="inline-flex items-center gap-2 px-6 py-3 border border-gray-300 dark:border-gray-600 text-gray-900 dark:text-white hover:bg-gray-100 dark:hover:bg-gray-800 font-semibold rounded-lg transition-colors">
              <ScanSearch className="w-5 h-5" /> Scan my repository
            </a>
          )}
          </div>
          <p className="mt-4 mb-12 text-sm text-gray-500 dark:text-gray-400 max-w-2xl mx-auto">
            The sample needs no sign-in. To scan your own code you sign in with GitHub, which asks for read and write access to your repositories.
            ClarityCode changes nothing on GitHub until you create a pull request. Parts of your code are sent to an AI provider for some features. You can disconnect at any time in Plan &amp; settings.
          </p>

          <h2 id="profile-review" className="mb-4 text-lg font-semibold text-gray-900 dark:text-white">Or review a GitHub profile, without signing in</h2>
          <SearchBar onSearch={handleSearch} loading={loading} />

          {error && <p className="text-red-500 mt-6 font-medium">{error}</p>}
        </div>
      )}

      {!data && <SampleReport isSignedIn={isSignedIn} />}

      {/* ================= RESULTS ================= */}
      {data && (
        <div className="max-w-7xl mx-auto px-4 py-8 space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
          {/* 🔥 HEADER */}
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <div>
              <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
                Profile Analysis
              </h1>
              <p className="text-gray-500 dark:text-gray-400">
                Comprehensive GitHub profile evaluation
              </p>
            </div>

            <div className="flex gap-3">
              <button
                onClick={() => setSharing(true)}
                className="flex items-center gap-2 px-4 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-lg transition-colors"
              >
                <Share2 className="w-4 h-4" />
                Share
              </button>

              <button
                onClick={handleReset}
                className="flex items-center gap-2 px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 transition-colors shadow-lg hover:shadow-emerald-500/30"
              >
                <RotateCcw className="w-4 h-4" />
                New Analysis
              </button>
            </div>
          </div>

          {/* PROFILE CARD */}
          <ProfileCard profile={data.profile} />

          {/* STATS */}
          <StatsGrid
            stats={[
              { title: "Open PRs", value: data.pullRequests.open, icon: "pullRequests" },
              { title: "Merged PRs", value: data.pullRequests.merged, icon: "pullRequests", color: "purple" },
              { title: "Commits", value: data.recentActivity.commits, icon: "commits", color: "green" },
              {
                title: "Active Repos",
                value: data.recentActivity.activeRepositories,
                icon: "trending",
                color: "orange"
              },
            ]}
          />

          {/* AI ANALYSIS */}
          {aiLoading ? (
            <Card>
              <CardContent className="text-center py-12">
                <div className="flex flex-col items-center justify-center gap-4">
                  <div className="w-8 h-8 border-4 border-indigo-500/30 border-t-indigo-500 rounded-full animate-spin" />
                  <p className="text-gray-500 dark:text-gray-400 animate-pulse">
                    AI Analysis in progress.....
                  </p>
                </div>
              </CardContent>
            </Card>
          ) : (
            analysis && "error" in analysis ? (
              <Card>
                <CardContent className="text-center py-12">
                  <p className="text-gray-500 dark:text-gray-400 mb-4">The AI analysis could not be completed.</p>
                  <button
                    onClick={() => fetchProfileAnalysis(data)}
                    className="px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 transition-colors"
                  >
                    Try again
                  </button>
                </CardContent>
              </Card>
            ) : analysis && (
              <ProfileAIAnalysis
                analysis={analysis}
              />
            )
          )}
        </div>
      )}

      {/* SHARE MODAL */}
      <ShareModal
        isOpen={sharing}
        onClose={() => setSharing(false)}
        profileUrl={typeof window !== "undefined" ? window.location.href : ""}
        username={data?.profile?.username || ""}
      />
    </Layout>
  );
}
