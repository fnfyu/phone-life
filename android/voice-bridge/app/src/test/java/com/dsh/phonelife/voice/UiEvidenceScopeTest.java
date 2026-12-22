package com.dsh.phonelife.voice;

/** Same production policy used by the Android snapshot/event adapter. */
public final class UiEvidenceScopeTest {
    static void check(boolean value,String message){if(!value)throw new AssertionError(message);}
    public static void main(String[] args){
        check(!UiEvidenceScope.affectsObservation(2,109,false),"status-bar content must not expire another active app's snapshot");
        check(UiEvidenceScope.affectsObservation(109,109,false),"current app changes expire its node refs");
        check(UiEvidenceScope.affectsObservation(2,109,true),"window/foreground/layout changes remain global");
        check(UiEvidenceScope.affectsObservation(-1,109,false),"unknown event origin is not proof of irrelevance");
        check(UiEvidenceScope.affectsObservation(2,-1,false),"without an active snapshot events stay conservative");
        check(UiEvidenceScope.validScreenBounds(48,361,1032,505,1080,2408),"actual visible diagnostic button bounds accepted");
        check(!UiEvidenceScope.validScreenBounds(48,2363,1032,2360,1080,2408),"actual OEM offscreen inverted rectangle never exported");
        check(!UiEvidenceScope.validScreenBounds(-1,20,100,80,1080,2408),"out-of-screen area never made into a node ref");
        check(!UiEvidenceScope.validScreenBounds(10,10,10,20,1080,2408),"empty rectangle rejected");
        System.out.println("UI evidence scope contract checks passed");
    }
}
