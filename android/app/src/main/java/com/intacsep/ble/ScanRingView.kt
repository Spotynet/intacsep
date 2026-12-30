package com.intacsep.ble

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.util.AttributeSet
import android.view.View
import androidx.core.content.ContextCompat
import kotlin.math.min

class ScanRingView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : View(context, attrs) {
    var running: Boolean = false
        set(value) {
            field = value
            invalidate()
        }

    private val ringBounds = RectF()
    private val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }
    private val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }
    private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
    }
    private val iconPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val size = min(width, height).toFloat()
        val cx = width / 2f
        val cy = height / 2f
        val stroke = size * 0.035f
        val radius = size / 2f - stroke
        ringBounds.set(cx - radius, cy - radius, cx + radius, cy + radius)

        trackPaint.strokeWidth = stroke
        trackPaint.color = ContextCompat.getColor(context, R.color.ring_track)
        canvas.drawArc(ringBounds, 0f, 360f, false, trackPaint)

        ringPaint.strokeWidth = stroke
        ringPaint.color = ContextCompat.getColor(
            context,
            if (running) R.color.brand_primary else R.color.ring_idle,
        )
        canvas.drawArc(ringBounds, -90f, if (running) 360f else 96f, false, ringPaint)

        fillPaint.color = ContextCompat.getColor(context, R.color.brand_dark_mid)
        canvas.drawCircle(cx, cy, radius - stroke * 1.8f, fillPaint)

        val iconColor = ContextCompat.getColor(
            context,
            if (running) R.color.brand_primary else R.color.text_on_dark_sub,
        )
        iconPaint.color = iconColor
        iconPaint.strokeWidth = size * 0.035f
        val iconR = size * 0.13f
        canvas.drawArc(
            RectF(cx - iconR, cy - iconR, cx + iconR, cy + iconR),
            -50f,
            280f,
            false,
            iconPaint,
        )
        canvas.drawLine(cx, cy - iconR * 1.15f, cx, cy - iconR * 0.15f, iconPaint)
    }
}
