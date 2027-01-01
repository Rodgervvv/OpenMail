package com.rodgervvv.openmail.work

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.*
import com.rodgervvv.openmail.MainActivity
import com.rodgervvv.openmail.OpenMailApplication
import com.rodgervvv.openmail.R
import com.rodgervvv.openmail.domain.MailFetchRequest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.TimeUnit

class MailRefreshWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val repository = (applicationContext as OpenMailApplication).repository
        return try {
            if (repository.accounts().isEmpty()) return Result.success()
            val result = repository.refresh(MailFetchRequest(manual = false))
            if (result.added > 0 && repository.setting("notifications") == "true") {
                notifyNewMail(applicationContext, result.added, repository.setting("language") == "zh-CN")
            }
            // Mail is already committed. Optional AI and WebDAV failures cannot undo it.
            withTimeoutOrNull(45_000) {
                try {
                    if (repository.webDavConfig().enabled) repository.syncNow()
                    repository.analyzePending(3)
                } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { }
            }
            if (result.failed == 0) Result.success() else Result.retry()
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: Exception) {
            Result.retry()
        }
    }

    companion object {
        private const val WORK = "openmail.periodic-refresh"
        private const val CHANNEL = "openmail.new-mail"
        private const val NOTIFICATION_ID = 1001

        fun schedule(context: Context) {
            val work = PeriodicWorkRequestBuilder<MailRefreshWorker>(15, TimeUnit.MINUTES)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.KEEP, work)
        }

        fun cancel(context: Context) { WorkManager.getInstance(context).cancelUniqueWork(WORK) }

        fun ensureChannel(context: Context) {
            val manager = context.getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(NotificationChannel(CHANNEL, "New mail", NotificationManager.IMPORTANCE_DEFAULT))
        }

        private fun notifyNewMail(context: Context, count: Int, chinese: Boolean) {
            if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
            val target = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
                putExtra("openInboxes", true)
            }
            val intent = PendingIntent.getActivity(context, 0, target, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            val notification = NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("OpenMail")
                .setContentText(if (chinese) "收到 $count 封新邮件" else if (count == 1) "1 new message" else "$count new messages")
                .setContentIntent(intent)
                .setAutoCancel(true)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .build()
            NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, notification)
        }
    }
}
