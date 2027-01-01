package com.rodgervvv.openmail

import android.app.Application
import com.rodgervvv.openmail.data.MailRepository
import com.rodgervvv.openmail.storage.KeystoreSecretStore
import com.rodgervvv.openmail.storage.MailDatabase
import com.rodgervvv.openmail.work.MailRefreshWorker
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class OpenMailApplication : Application() {
    val repository: MailRepository by lazy {
        MailRepository(MailDatabase(this), KeystoreSecretStore(this))
    }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onCreate() {
        super.onCreate()
        MailRefreshWorker.ensureChannel(this)
        scope.launch {
            repository.recoverInterruptedSends()
            if (repository.accounts().isNotEmpty()) MailRefreshWorker.schedule(this@OpenMailApplication)
        }
    }
}
