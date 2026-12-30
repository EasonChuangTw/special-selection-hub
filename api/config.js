/**
 * Vercel Serverless Function：安全提供前端公開之 Supabase 連線設定
 * 僅從 Vercel Environment Variables 讀取公開金鑰，絕不暴露 Service Role Key。
 */
module.exports = function handler(_req, res) {
    const supabaseUrl = (process.env.SUPABASE_URL || "").trim();
    const supabaseAnonKey = (process.env.SUPABASE_ANON_KEY || "").trim();
    const studentIdBucket = (process.env.STORAGE_BUCKET_STUDENT_IDS || "student-id-verifications").trim();

    const isPlaceholderUrl = !supabaseUrl || supabaseUrl.includes("your-project-id");
    const isPlaceholderKey = !supabaseAnonKey || supabaseAnonKey.includes("your-supabase-anon-key");
    const configured = !isPlaceholderUrl && !isPlaceholderKey;

    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({
        configured,
        supabaseUrl: configured ? supabaseUrl : "",
        supabaseAnonKey: configured ? supabaseAnonKey : "",
        studentIdBucket
    });
};
