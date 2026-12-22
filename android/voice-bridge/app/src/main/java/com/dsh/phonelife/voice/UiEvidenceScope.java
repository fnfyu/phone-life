package com.dsh.phonelife.voice;

/** Platform-independent rules for the actual Android evidence adapter. */
public final class UiEvidenceScope {
    private UiEvidenceScope() { }
    public static boolean affectsObservation(int eventWindowId,int snapshotWindowId,boolean windowTopologyChanged){
        // Window/foreground/keyboard changes are global. A known other window's
        // content update is not an update of this snapshot (e.g. status clock).
        return windowTopologyChanged || eventWindowId<0 || snapshotWindowId<0 || eventWindowId==snapshotWindowId;
    }
    public static boolean validScreenBounds(int left,int top,int right,int bottom,int width,int height){
        return width>0 && height>0 && left>=0 && top>=0 && right>left && bottom>top && right<=width && bottom<=height;
    }
}
