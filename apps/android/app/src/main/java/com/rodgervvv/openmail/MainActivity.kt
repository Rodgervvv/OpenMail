package com.rodgervvv.openmail

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import com.rodgervvv.openmail.ui.MailViewModel
import com.rodgervvv.openmail.ui.OpenMailScreen

class MainActivity : ComponentActivity() {
    private val model by viewModels<MailViewModel>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent { OpenMailScreen(model) }
        if (intent.getBooleanExtra("openInboxes", false)) model.showInbox()
    }

    override fun onResume() {
        super.onResume()
        model.foreground()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.getBooleanExtra("openInboxes", false)) model.showInbox()
    }
}
