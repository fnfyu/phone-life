package com.dsh.phonelife.voice;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.os.Bundle;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** Explicit static, reversible fixture only. No preferences, database, network, permissions or audio. */
public final class UiDiagnosticActivity extends Activity {
    private int count;
    private TextView counter;
    private String selection;
    @Override public void onCreate(Bundle state){
        super.onCreate(state);
        String mode=getIntent().getStringExtra("viewMode");
        if("workflow".equals(mode)){showWorkflowHome();return;}
        if(!"secure".equals(mode) && !"canvas".equals(mode) && !"keyboard".equals(mode) && !"dialog".equals(mode))mode="native";
        if("secure".equals(mode))getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        LinearLayout page=new LinearLayout(this);page.setOrientation(LinearLayout.VERTICAL);page.setPadding(dp(16),dp(16),dp(16),dp(16));
        counter=new TextView(this);counter.setId(View.generateViewId());counter.setTextSize(22);updateCounter();page.addView(counter);
        TextView title=new TextView(this);title.setText("Phone Life UI fixture · "+mode+"\nAll actions stay in this temporary screen.");page.addView(title);
        if("canvas".equals(mode)){
            page.addView(new CanvasFixture(this),new LinearLayout.LayoutParams(-1,dp(260)));setContentView(page);return;
        }
        ScrollView scroll=new ScrollView(this);LinearLayout body=new LinearLayout(this);body.setOrientation(LinearLayout.VERTICAL);scroll.addView(body);page.addView(scroll,new LinearLayout.LayoutParams(-1,0,1));
        button(body,"Increment counter",()->increment("native button"));
        namedParent(body,"Alpha group");namedParent(body,"Beta group");
        LinearLayout parent=new LinearLayout(this);parent.setContentDescription("Small clickable parent");parent.setClickable(true);parent.setOnClickListener(v->increment("passive label parent"));
        TextView passive=new TextView(this);passive.setText("Passive text");passive.setClickable(false);parent.addView(passive);body.addView(parent,new LinearLayout.LayoutParams(dp(180),dp(48)));
        Button disabled=button(body,"Disabled target",()->increment("disabled must never activate"));disabled.setEnabled(false);
        EditText editor=new EditText(this);editor.setHint("Reversible keyboard fixture 中英 input");editor.setSingleLine(false);body.addView(editor);
        button(body,"Show dialog / occlusion",()->showDialog());
        button(body,"Custom drawn canvas",()->startMode("canvas"));
        button(body,"Secure fixture",()->startMode("secure"));
        for(int i=1;i<=24;i++){
            TextView row=new TextView(this);row.setText("第 "+i+" 行 / Mixed Chinese English\n多行 multiline 内容 — safe scroll fixture");row.setPadding(0,dp(10),0,dp(10));body.addView(row);
        }
        setContentView(page);
        if("keyboard".equals(mode)){editor.requestFocus();editor.post(()->{InputMethodManager keyboard=getSystemService(InputMethodManager.class);if(keyboard!=null)keyboard.showSoftInput(editor,InputMethodManager.SHOW_IMPLICIT);});}
        if("dialog".equals(mode))page.post(this::showDialog);
    }
    private void namedParent(LinearLayout body,String name){
        LinearLayout group=new LinearLayout(this);group.setOrientation(LinearLayout.VERTICAL);group.setContentDescription(name);
        TextView heading=new TextView(this);heading.setText(name);group.addView(heading);button(group,"Duplicate label",()->increment(name));body.addView(group);
    }
    private LinearLayout workflowPage(String title){
        LinearLayout page=new LinearLayout(this);page.setOrientation(LinearLayout.VERTICAL);page.setPadding(dp(16),dp(16),dp(16),dp(16));
        TextView heading=new TextView(this);heading.setText(title);heading.setTextSize(24);page.addView(heading);setContentView(page);return page;
    }
    private void showWorkflowHome(){selection=null;LinearLayout page=workflowPage("Workflow home");button(page,"Open palette",this::showPalette);}
    private void showPalette(){
        LinearLayout page=workflowPage("Palette page");TextView instruction=new TextView(this);instruction.setText("Choose a color");page.addView(instruction);
        page.addView(new PaletteCanvas(this),new LinearLayout.LayoutParams(-1,dp(280)));
    }
    private void showSelection(String color){selection=color;LinearLayout page=workflowPage("Selection: "+color);
        button(page,"Apply selection",()->{LinearLayout result=workflowPage("Result: "+selection+" applied");button(result,"Start again",this::showWorkflowHome);});
        button(page,"Back to palette",this::showPalette);
    }
    private final class PaletteCanvas extends View {
        private final Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG);
        PaletteCanvas(Context context){super(context);setContentDescription("Color choices");}
        @Override public CharSequence getAccessibilityClassName(){return getClass().getName();}
        @Override protected void onDraw(Canvas canvas){super.onDraw(canvas);canvas.drawColor(Color.rgb(244,246,248));
            float y=dp(120),r=dp(38);paint.setColor(Color.rgb(240,130,30));canvas.drawRect(getWidth()*.25f-r,y-r,getWidth()*.25f+r,y+r,paint);
            paint.setColor(Color.rgb(30,100,220));canvas.drawCircle(getWidth()*.75f,y,r,paint);
        }
        @Override public boolean onTouchEvent(MotionEvent event){
            if(event.getAction()==MotionEvent.ACTION_UP){float y=dp(120),r=dp(38),x=event.getX(),dy=event.getY()-y;
                if(Math.hypot(x-getWidth()*.75f,dy)<=r){showSelection("blue");return true;}
                if(Math.abs(x-getWidth()*.25f)<=r&&Math.abs(dy)<=r){showSelection("orange");return true;}
            }
            return event.getAction()==MotionEvent.ACTION_DOWN;
        }
    }
    private void startMode(String mode){startActivity(new android.content.Intent(this,UiDiagnosticActivity.class).putExtra("viewMode",mode));}
    private void showDialog(){new AlertDialog.Builder(this).setTitle("Occlusion fixture").setMessage("Underlying targets must not receive a click.")
        .setPositiveButton("Close",(dialog,which)->dialog.dismiss()).setNegativeButton("Cancel",(dialog,which)->dialog.dismiss()).show();}
    private Button button(LinearLayout parent,String text,Runnable action){Button button=new Button(this);button.setText(text);button.setOnClickListener(view->action.run());parent.addView(button);return button;}
    private void increment(String source){count++;updateCounter();counter.setContentDescription("Counter changed by "+source);}
    private void updateCounter(){counter.setText("Counter: "+count);}
    private int dp(int value){return (int)(value*getResources().getDisplayMetrics().density+0.5f);}
    private final class CanvasFixture extends View {
        private final Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG);private final RectF target=new RectF();
        CanvasFixture(Context context){super(context);setContentDescription("Custom drawn fixture, no semantic button nodes");}
        @Override protected void onDraw(Canvas canvas){super.onDraw(canvas);canvas.drawColor(Color.rgb(240,244,248));target.set(dp(20),dp(40),getWidth()-dp(20),dp(150));
            paint.setColor(Color.rgb(32,96,160));canvas.drawRoundRect(target,dp(12),dp(12),paint);paint.setColor(Color.WHITE);paint.setTextSize(dp(20));canvas.drawText("Canvas 点击 / Increment",dp(30),dp(100),paint);}
        @Override public boolean onTouchEvent(MotionEvent event){if(event.getAction()==MotionEvent.ACTION_UP && target.contains(event.getX(),event.getY())){increment("canvas");invalidate();return true;}return event.getAction()==MotionEvent.ACTION_DOWN;}
    }
}
